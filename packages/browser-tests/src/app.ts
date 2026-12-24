import {
  blockDevice,
  consoleDevice,
  fileSystemDevice,
  memoryStorage,
  networkDevice,
  vsockDevice,
} from "lowland/devices";
import {
  MachinePanicError,
  bootMachine,
  workerDevice,
  type Device,
  type Machine,
} from "lowland/machine";
import { ethernetNetwork } from "lowland/network";
import { guestAgent, MountFlags, type ChildProcess, type Guest } from "lowland/guest";
import { BrowserFS } from "lowland/browser";
import type * as Protocol from "../../../distro/build-support/vm-test/protocol.ts";
import type { Status, Stop } from "../../../distro/build-support/vm-test/protocol.ts";

// The server strips the types from the VM test protocol shared with
// run-test.ts, so the page decides a test exactly as the Node runner does.
const { STATUS_PORT, decide, readStatus }: typeof Protocol = await import(
  "/vm-test-protocol.js" as string
);

async function collectProcess(child: ChildProcess) {
  const [status, stdout, stderr] = await Promise.all([
    child.status,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { status, stdout, stderr };
}

const rootfs = fetch("/rootfs.erofs").then(async (response) => {
  if (!response.ok) throw new Error(`failed to load rootfs: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
});

// Gives each guest a writable view of the same immutable image: the system
// beneath an overlay in guest memory, with fresh /run and /tmp.
async function enterSystem(guest: Guest) {
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/disk/by-id/virtio-root", "/lower", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  await guest.fs.mkdir("/rw");
  await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
  await guest.fs.mkdir("/rw/upper");
  await guest.fs.mkdir("/rw/work");
  await guest.fs.mkdir("/system");
  await guest.mount("overlay", "/system", {
    type: "overlay",
    data: "lowerdir=/lower,upperdir=/rw/upper,workdir=/rw/work",
  });
  await guest.enterRoot("/system");
  for (const [path, mode] of [
    ["/run", "0755"],
    ["/tmp", "1777"],
  ] as const) {
    await guest.fs.mkdir(path, { recursive: true });
    await guest.mount("tmpfs", path, { type: "tmpfs", data: `mode=${mode}` });
  }
}

interface BootOptions {
  cpus?: number;
  /** Attached after the system disk. */
  devices?: readonly Device[];
  args?: readonly string[];
  workerPool?: number;
}

// Boots a machine with the guest agent and enters its system.
async function bootGuest(options: BootOptions = {}) {
  const agent = guestAgent();
  const machine = await bootMachine({
    cpus: options.cpus ?? 1,
    runtime: { workerPool: options.workerPool },
    devices: [
      blockDevice(memoryStorage(await rootfs), { serial: "root" }),
      ...(options.devices ?? []),
      agent,
    ],
    args: options.args,
  });
  try {
    const guest = await agent.init(machine);
    await enterSystem(guest);
    return { machine, guest };
  } catch (error) {
    await machine.close();
    throw error;
  }
}

async function shutdown(guest: Guest) {
  const exit = await guest.shutdown({ timeoutMs: 10_000 });
  if (exit.reason !== "poweroff") throw new Error(`machine did not power off: ${exit.reason}`);
}

const disk_modules = {
  devices: import.meta.resolve("lowland/devices"),
  machine: import.meta.resolve("lowland/machine"),
};

async function opfsDiskDevice(handle: FileSystemFileHandle, capacity?: number) {
  const worker = new Worker("/opfs-disk-worker.js", { type: "module" });
  const devicePromise = workerDevice(worker);
  worker.postMessage({
    modules: disk_modules,
    handle,
    capacity,
    serial: "data",
  });
  try {
    const device = await devicePromise;
    void device.virtio.closed.finally(() => worker.terminate()).catch(() => {});
    return device;
  } catch (error) {
    worker.terminate();
    throw error;
  }
}

// Boots a guest, runs the scenario, and always shuts the machine down.
// Scenarios return plain JSON so specs assert on the result directly.
async function withGuest<T>(scenario: (guest: Guest) => Promise<T>, options?: BootOptions) {
  const { guest } = await bootGuest(options);
  try {
    return await scenario(guest);
  } finally {
    await shutdown(guest);
  }
}

const bootSmoke = () =>
  withGuest(async (guest) => {
    const result = await collectProcess(await guest.spawn(["uname", "-a"]));
    return { ...result, machineClosed: true };
  });

const openFile = () =>
  withGuest(async (guest) => {
    await guest.fs.writeTextFile("/tmp/file", "read this");
    const file = await guest.fs.open("/tmp/file");
    try {
      return await new Response(file.readable).text();
    } finally {
      await file.close();
    }
  });

const opfsWorkerDiskRoundTrip = async () => {
  const directory = await navigator.storage.getDirectory();
  const name = "virtio-worker-round-trip.img";
  await directory.removeEntry(name).catch((error) => {
    if (error.name !== "NotFoundError") throw error;
  });
  const handle = await directory.getFileHandle(name, { create: true });
  const marker = "opfs-worker-virtio-round-trip";

  try {
    const first = await opfsDiskDevice(handle, 1024 * 1024);
    const write = await withGuest(
      async (guest) =>
        collectProcess(
          await guest.spawn([
            "sh",
            "-c",
            `printf '%s\\n' '${marker}' | dd of=/dev/disk/by-id/virtio-data bs=512 conv=fsync 2>/dev/null`,
          ]),
        ),
      { devices: [first] },
    );

    const second = await opfsDiskDevice(handle);
    const read = await withGuest(
      async (guest) =>
        collectProcess(
          await guest.spawn([
            "sh",
            "-c",
            "dd if=/dev/disk/by-id/virtio-data bs=512 count=1 2>/dev/null | head -n 1",
          ]),
        ),
      { devices: [second] },
    );
    return { marker, write, read };
  } finally {
    await directory.removeEntry(name);
  }
};

// A second worker opening the same disk should report a busy disk on all engines.
const opfsWorkerDiskLocked = async () => {
  const directory = await navigator.storage.getDirectory();
  const name = "virtio-worker-locked.img";
  await directory.removeEntry(name).catch((error) => {
    if (error.name !== "NotFoundError") throw error;
  });
  const handle = await directory.getFileHandle(name, { create: true });
  const holder = new Worker("/opfs-disk-worker.js", { type: "module" });
  const challenger = new Worker("/opfs-disk-worker.js", { type: "module" });
  try {
    const held = workerDevice(holder);
    holder.postMessage({ modules: disk_modules, handle, capacity: 1024 * 1024 });
    await held;
    const challenged = workerDevice(challenger);
    challenger.postMessage({ modules: disk_modules, handle });
    try {
      await challenged;
      return { rejected: false };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return { rejected: true, name: error.name, message: error.message };
    }
  } finally {
    holder.terminate();
    challenger.terminate();
    // Termination releases the access handle asynchronously.
    for (let attempt = 0; ; attempt++) {
      try {
        await directory.removeEntry(name);
        break;
      } catch (error) {
        if (attempt === 20) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }
};

const spawnStress = () =>
  withGuest(async (guest) => {
    // One in-guest shell spawning a vfork+exec pair per iteration at full
    // burst rate, with no host round-trip pacing between iterations. This is
    // the workload that exhausts WebKit's shared-memory address-space budget
    // when spawns outpace its asynchronous reservation reclaim: paced
    // spawning passes everywhere, bursts are what break.
    const script = "i=0; while [ $i -lt 100 ]; do ls / >/dev/null || exit 1; i=$((i+1)); done";
    return collectProcess(await guest.spawn(["sh", "-c", script]));
  });

// Use the same maximum as the BusyBox processes we measure. In WebKit
// headroom is a byte budget, so 4 GiB probes miss small reservations.
async function memoryHeadroom() {
  const source = `const memories = [];
    try {
      while (memories.length < 1000)
        memories.push(new WebAssembly.Memory({ initial: 1, maximum: 256 * 1024 * 1024 / 65536, shared: true }));
    } catch {}
    postMessage(memories.length);`;
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const worker = new Worker(url);
  try {
    return await new Promise<number>((resolve, reject) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = reject;
    });
  } finally {
    worker.terminate();
    URL.revokeObjectURL(url);
  }
}

const execReservations = (depth: number) =>
  withGuest(
    async (guest) => {
      const before = await memoryHeadroom();
      // Each image execs the next, and the last waits for its stdin to close.
      const chain = 'n=$((n-1)); [ $n -gt 0 ] && exec sh -c "$S"; echo ready; read line || true';
      const child = await guest.spawn(["env", `n=${depth}`, `S=${chain}`, "sh", "-c", chain]);
      const stderr = new Response(child.stderr).text();
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      let stdout = "";
      const read = async () => {
        const { done, value } = await reader.read();
        if (!done) stdout += decoder.decode(Uint8Array.from(value), { stream: true });
        return !done;
      };
      while (!stdout.includes("ready") && (await read()));
      // Only the last image is live now. Exec used to leave every earlier
      // image's memory reachable from the process's worker, which Chromium
      // never collects, so the chain held one reservation per exec.
      const during = await memoryHeadroom();
      await child.stdin.close();
      while (await read());
      return { before, during, status: await child.status, stdout, stderr: await stderr };
    },
    {
      // Workers that the pool reuses hold memories of their past threads
      // until they collect them, as many as reuseReservations allows, which
      // would blur what the chain holds.
      workerPool: 0,
    },
  );

// WebKit returns a dropped reservation asynchronously, so give the probe's
// memories (and any short-lived guest processes) time to come back before
// the next step allocates.
const settle = () => new Promise((resolve) => setTimeout(resolve, 2000));

// A burst of short-lived processes leaves workers for the pool to reuse,
// each holding the memories of its past threads until it collects them:
// the reservations the pool holds once the burst is over.
const reuseReservations = (processes: number) =>
  withGuest(async (guest) => {
    await settle();
    const before = await memoryHeadroom();
    const script = `i=0; while [ $i -lt ${processes} ]; do ls / >/dev/null || exit 1; i=$((i+1)); done`;
    const result = await collectProcess(await guest.spawn(["sh", "-c", script]));
    await settle();
    return { ...result, before, after: await memoryHeadroom() };
  });

const processReservations = (count: number) =>
  withGuest(async (guest) => {
    // Each background sleep is spawned by the shell and execs straight away, so it
    // should hold exactly one reservation: its own program's memory. A
    // spawn that copies the shell first holds a second one for the copy.
    const script = [
      "echo idle",
      "read _ || exit 1",
      "i=0",
      "pids=",
      `while [ $i -lt ${count} ]; do`,
      "  sleep 120 &",
      '  pids="$pids $!"',
      "  i=$((i+1))",
      "done",
      "for pid in $pids; do",
      "  attempt=0",
      "  until [ \"$(tr '\\000' ' ' < /proc/$pid/cmdline)\" = 'sleep 120 ' ]; do",
      "    attempt=$((attempt+1))",
      "    [ $attempt -lt 500 ] || exit 2",
      "    sleep 0.01",
      "  done",
      "done",
      "echo ready",
      "read _",
      "kill $pids",
      "wait",
    ].join("\n");
    const child = await guest.spawn(["sh", "-c", script]);
    const stderr = new Response(child.stderr).text();
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let stdout = "";
    // Reads stdout until marker appears, or to EOF without one.
    const output = async (marker?: string) => {
      while (marker === undefined || !stdout.includes(marker)) {
        const { done, value } = await reader.read();
        if (done) return false;
        stdout += decoder.decode(Uint8Array.from(value), { stream: true });
      }
      return true;
    };
    const stdin = child.stdin.getWriter();
    const proceed = () => stdin.write(new TextEncoder().encode("\n"));

    let idle;
    let held;
    if (await output("idle\n")) {
      // Boot and the agent's exec of this shell also leave workers for
      // WebKit to reclaim. Let both measurements start from a quiet guest.
      await settle();
      idle = await memoryHeadroom();
      await settle();
      await proceed().catch(() => {});
      if (await output("ready\n")) {
        await settle();
        held = await memoryHeadroom();
      }
      await proceed().catch(() => {});
    }
    await stdin.close().catch(() => {});
    await output();
    return {
      status: await child.status,
      stdout,
      stderr: await stderr,
      idle,
      held,
    };
  });

const remoteMemoryMetadata = () =>
  withGuest(
    async (guest) => {
      const script = [
        "MARKER=remote-vm-environ sleep 30 &",
        "pid=$!",
        "attempt=0",
        "while [ $attempt -lt 500 ]; do",
        "  cmdline=$(tr '\\000' ' ' < /proc/$pid/cmdline)",
        '  [ "$cmdline" = "sleep 30 " ] && break',
        "  attempt=$((attempt+1))",
        // Reading /proc does not block. Yield the single guest CPU so the
        // background child can reach execve instead of exhausting a retry
        // count while it still has the parent shell's command line.
        "  sleep 0.01",
        "done",
        "environ=$(tr '\\000' '\\n' < /proc/$pid/environ)",
        "auxv_size=$(wc -c < /proc/$pid/auxv)",
        "kill $pid",
        "wait $pid 2>/dev/null || true",
        'printf \'cmdline=%s\\nenviron=%s\\nauxv=%s\\n\' "$cmdline" "$(printf \'%s\\n\' "$environ" | grep \'^MARKER=\')" "$auxv_size"',
      ].join("\n");
      return collectProcess(await guest.spawn(["sh", "-c", script]));
    },
    { cpus: 1 },
  );

let lifecycleGuest: { guest: Guest; machine: Machine } | undefined;

const startRemoteMemoryLifecycle = async () => {
  if (lifecycleGuest) throw new Error("remote-memory lifecycle guest is already running");
  lifecycleGuest = await bootGuest();
};

const runRemoteMemoryLifecycleBatch = async (batch: string | number, iterations: number) => {
  if (!lifecycleGuest) throw new Error("remote-memory lifecycle guest is not running");
  const script = [
    "i=0",
    `while [ $i -lt ${iterations} ]; do`,
    `  MARKER=remote-vm-lifecycle-${batch}-$i sleep 30 &`,
    "  pid=$!",
    "  attempt=0",
    "  while [ $attempt -lt 500 ]; do",
    "    cmdline=$(tr '\\000' ' ' < /proc/$pid/cmdline)",
    '    [ "$cmdline" = "sleep 30 " ] && break',
    "    attempt=$((attempt+1))",
    // This is a readiness wait, not a throughput assertion. Without a
    // blocking operation the observer can win every timeslice and consume
    // all retries before the child changes its /proc identity at execve.
    "    sleep 0.01",
    "  done",
    "  environ=$(tr '\\000' '\\n' < /proc/$pid/environ | grep '^MARKER=')",
    "  auxv_size=$(wc -c < /proc/$pid/auxv)",
    "  kill $pid",
    "  wait $pid 2>/dev/null || true",
    '  [ "$cmdline" = "sleep 30 " ] || exit 10',
    `  [ "$environ" = "MARKER=remote-vm-lifecycle-${batch}-$i" ] || exit 11`,
    '  [ "$auxv_size" -gt 0 ] || exit 12',
    "  i=$((i+1))",
    "done",
    "printf 'batch=%s processes=%s\\n' \"" + batch + '" "$i"',
  ].join("\n");
  return collectProcess(await lifecycleGuest.guest.spawn(["sh", "-c", script]));
};

// Kernel threads run in workers too, and Linux starts some of them lazily
// (a workqueue worker when one is needed), so a test of reclaimed process
// workers needs their number.
const countRemoteMemoryLifecycleKernelThreads = async () => {
  if (!lifecycleGuest) throw new Error("remote-memory lifecycle guest is not running");
  const result = await collectProcess(
    await lifecycleGuest.guest.spawn([
      "sh",
      "-c",
      "grep -l '^PPid:[[:space:]]*2$' /proc/[0-9]*/status 2>/dev/null | wc -l",
    ]),
  );
  // kthreadd's children, and kthreadd.
  return Number(result.stdout.trim()) + 1;
};

const closeRemoteMemoryLifecycle = async () => {
  if (!lifecycleGuest) return;
  const { machine } = lifecycleGuest;
  lifecycleGuest = undefined;
  await machine.close();
};

async function fetchBytes(path: string) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`failed to load ${path}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

const bootInitramfs = fetchBytes("/boot.cpio");

async function runInstalledSystem(path: string, cpus: number) {
  const [initcpio, disk] = await Promise.all([bootInitramfs, fetchBytes(path)]);
  const root = blockDevice({
    capacity: disk.byteLength,
    read(offset, target) {
      const source = disk.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
  });

  // vm-test.testDisk: test-init runs the test and reports its exit status
  // on STATUS_PORT before powering off, exactly as under run-test.ts.
  let output = "";
  const decoder = new TextDecoder();
  const outputStream = () =>
    new WritableStream<Uint8Array>({
      write(chunk) {
        // Virtio console output may be a view into shared WebAssembly memory,
        // which TextDecoder deliberately rejects in Chromium and Firefox.
        output += decoder.decode(Uint8Array.from(chunk), { stream: true });
      },
    });
  const input = new ReadableStream({
    start(controller) {
      controller.close();
    },
  });

  let status: Status | undefined;
  const vsock = vsockDevice();
  vsock.listen(STATUS_PORT, async (connection) => {
    try {
      status = await readStatus(
        (async function* () {
          for (;;) {
            const chunk = await connection.read();
            if (chunk.byteLength === 0) return;
            yield chunk;
          }
        })(),
      );
    } finally {
      connection.close();
    }
  });

  const machine = await bootMachine({
    cpus,
    bootConsole: outputStream(),
    initramfs: [initcpio],
    devices: [root, consoleDevice(input, outputStream()), vsock],
  });
  const stop = await machine.exited.then((exit): Stop => {
    if (exit.reason === "poweroff") return "poweroff";
    if (exit.reason === "crash" && exit.error instanceof MachinePanicError) return "panic";
    if (exit.reason === "crash") return { error: exit.error };
    return { error: new Error(`machine ended (${exit.reason})`) };
  });
  const { outcome, reason } = decide(status, stop);
  if (outcome !== "pass") throw new Error(`${outcome}: ${reason}\n${output}`);
}

const schedulerHandoffStress = (cpus = 2) => runInstalledSystem("/scheduler-handoff.erofs", cpus);

const remoteMemoryProtocol = () => runInstalledSystem("/remote-vm.erofs", 2);

const remoteMemoryBusy = () => runInstalledSystem("/remote-vm-busy.erofs", 2);

const posixSpawnHandoffStress = () => runInstalledSystem("/posix-spawn-stress.erofs", 1);

const growWhileThreadsEnd = () => runInstalledSystem("/grow-while-threads-end.erofs", 4);

const threadTraps = () => runInstalledSystem("/thread-trap.erofs", 1);

async function lookup(fs: BrowserFS, parent: BrowserFS["root"], name: string) {
  const node = await fs.lookup(parent, name);
  if (!node) throw new Error(`missing OPFS entry: ${name}`);
  return node;
}

const opfsVirtioFileSystem = async () => {
  const storage = await navigator.storage.getDirectory();
  await storage.removeEntry("virtio-fs-test", { recursive: true }).catch(() => {});
  const directory = await storage.getDirectoryHandle("virtio-fs-test", { create: true });
  const filesystem = new BrowserFS(directory);
  const created = await filesystem.create(filesystem.root, "hello", 0x40 | 0x80 | 0x2, {
    mode: 0o100640,
    uid: 1000,
    gid: 1000,
  });
  const input = new TextEncoder().encode("persistent");
  await filesystem.write(created.node, created.handle, 0n, input);
  const output = await filesystem.read(created.node, created.handle, 0n, input.length);
  const directoryNode = await filesystem.mkdir(filesystem.root, "directory", {
    mode: 0o040750,
    uid: 1000,
    gid: 1000,
  });
  const nested = await filesystem.create(directoryNode, "nested", 0x40 | 0x80 | 0x2, {
    mode: 0o100600,
    uid: 1000,
    gid: 1000,
  });
  await filesystem.write(nested.node, nested.handle, 0n, new TextEncoder().encode("before"));
  await filesystem.rename(filesystem.root, "directory", filesystem.root, "moved-directory");
  await filesystem.write(nested.node, nested.handle, 0n, new TextEncoder().encode("after"));
  await filesystem.rename(filesystem.root, "hello", filesystem.root, "renamed");
  const entries = (
    await filesystem.readdir(filesystem.root, await filesystem.opendir(filesystem.root))
  )
    .map((entry) => entry.name)
    .sort();

  const reopened = new BrowserFS(directory);
  const node = await lookup(reopened, reopened.root, "renamed");
  const handle = await reopened.open(node, 0);
  const persisted = await reopened.read(node, handle, 0n, input.length);
  const movedDirectory = await lookup(reopened, reopened.root, "moved-directory");
  const nestedNode = await lookup(reopened, movedDirectory, "nested");
  const nestedHandle = await reopened.open(nestedNode, 0);
  const nestedPersisted = await reopened.read(nestedNode, nestedHandle, 0n, 5);
  await filesystem.setattr(created.node, {
    mtime: { seconds: 123n, nanoseconds: 456_000_000 },
  });
  const stat = await filesystem.getattr(created.node);
  if (!stat.mtime) throw new Error("missing modification time after setattr");

  const concurrent = await filesystem.create(filesystem.root, "concurrent", 0x40 | 0x80 | 0x2, {
    mode: 0o100600,
    uid: 1000,
    gid: 1000,
  });
  await filesystem.write(
    concurrent.node,
    concurrent.handle,
    0n,
    new TextEncoder().encode("000000"),
  );
  await Promise.all([
    filesystem.write(concurrent.node, concurrent.handle, 0n, new TextEncoder().encode("abc")),
    filesystem.write(concurrent.node, concurrent.handle, 3n, new TextEncoder().encode("def")),
  ]);
  const concurrentData = await filesystem.read(concurrent.node, concurrent.handle, 0n, 6);
  await filesystem.unlink(filesystem.root, "concurrent");

  const old = await filesystem.create(filesystem.root, "identity", 0x40 | 0x80 | 0x2, {
    mode: 0o100600,
    uid: 1000,
    gid: 1000,
  });
  await filesystem.write(old.node, old.handle, 0n, new TextEncoder().encode("old"));
  await filesystem.unlink(filesystem.root, "identity");
  const replacement = await filesystem.create(filesystem.root, "identity", 0x40 | 0x80 | 0x2, {
    mode: 0o100600,
    uid: 1000,
    gid: 1000,
  });
  await filesystem.write(replacement.node, replacement.handle, 0n, new TextEncoder().encode("new"));
  await filesystem.write(old.node, old.handle, 0n, new TextEncoder().encode("OLD")).catch(() => {});
  const replacementData = await filesystem.read(replacement.node, replacement.handle, 0n, 3);
  await filesystem.unlink(filesystem.root, "identity");

  const externalOld = await filesystem.create(
    filesystem.root,
    "external-identity",
    0x40 | 0x80 | 0x2,
    { mode: 0o100600, uid: 1000, gid: 1000 },
  );
  await directory.removeEntry("external-identity");
  const missing = await filesystem.lookup(filesystem.root, "external-identity");
  const externalFile = await directory.getFileHandle("external-identity", { create: true });
  const externalWritable = await externalFile.createWritable();
  await externalWritable.write("new");
  await externalWritable.close();
  await filesystem
    .write(externalOld.node, externalOld.handle, 0n, new TextEncoder().encode("OLD"))
    .catch(() => {});
  const externalReplacement = await lookup(filesystem, filesystem.root, "external-identity");
  const externalReplacementHandle = await filesystem.open(externalReplacement, 0);
  const externalReplacementData = await filesystem.read(
    externalReplacement,
    externalReplacementHandle,
    0n,
    3,
  );
  await filesystem.unlink(filesystem.root, "external-identity");

  const renameSource = await filesystem.create(
    filesystem.root,
    "rename-source",
    0x40 | 0x80 | 0x2,
    { mode: 0o100600, uid: 1000, gid: 1000 },
  );
  await filesystem.write(
    renameSource.node,
    renameSource.handle,
    0n,
    new TextEncoder().encode("source"),
  );
  const renameDestination = await filesystem.create(
    filesystem.root,
    "rename-destination",
    0x40 | 0x80 | 0x2,
    { mode: 0o100600, uid: 1000, gid: 1000 },
  );
  await filesystem.write(
    renameDestination.node,
    renameDestination.handle,
    0n,
    new TextEncoder().encode("destination"),
  );
  await filesystem.rename(filesystem.root, "rename-source", filesystem.root, "rename-destination");
  const renamed = await lookup(filesystem, filesystem.root, "rename-destination");
  const renamedHandle = await filesystem.open(renamed, 0);
  const renameDestinationData = await filesystem.read(renamed, renamedHandle, 0n, 6);
  const renameSourceMissing =
    (await filesystem.lookup(filesystem.root, "rename-source")) === undefined;
  const replacedHandleStale = await filesystem.getattr(renameDestination.node).then(
    () => false,
    () => true,
  );
  await filesystem.unlink(filesystem.root, "rename-destination");
  return {
    concurrent: new TextDecoder().decode(concurrentData),
    entries,
    externalMissing: missing === undefined,
    externalReplacement: new TextDecoder().decode(externalReplacementData),
    mode: stat.mode & 0o777,
    mtime: `${stat.mtime.seconds}.${String(stat.mtime.nanoseconds).padStart(9, "0")}`,
    nestedPersisted: new TextDecoder().decode(nestedPersisted),
    output: new TextDecoder().decode(output),
    persisted: new TextDecoder().decode(persisted),
    renameDestination: new TextDecoder().decode(renameDestinationData),
    renameSourceMissing,
    replacedHandleStale,
    replacement: new TextDecoder().decode(replacementData),
  };
};

const opfsVirtioFileSystemGuest = async () => {
  const storage = await navigator.storage.getDirectory();
  await storage.removeEntry("virtio-fs-guest-test", { recursive: true }).catch(() => {});
  const directory = await storage.getDirectoryHandle("virtio-fs-guest-test", { create: true });
  const filesystem = new BrowserFS(directory);
  const input = new Uint8Array(256 * 1024);
  for (let index = 0; index < input.length; index += 1) input[index] = index % 251;

  const mounted = await withGuest(
    async (guest) => {
      const mount = await collectProcess(
        await guest.spawn([
          "sh",
          "-c",
          "mkdir -p /tmp/shared && mount -t virtiofs browser-test /tmp/shared",
        ]),
      );
      if (!mount.status.success) throw new Error(`mount failed: ${mount.stderr}`);
      await guest.fs.writeFile("/tmp/shared/persistent", input);
      const output = await guest.fs.readFile("/tmp/shared/persistent");
      return {
        size: output.byteLength,
        first: output[0],
        last: output.at(-1),
      };
    },
    {
      devices: [
        fileSystemDevice(filesystem, {
          tag: "browser-test",
          cache: false,
        }),
      ],
    },
  );

  const reopened = new BrowserFS(directory);
  const node = await lookup(reopened, reopened.root, "persistent");
  const handle = await reopened.open(node, 0);
  const persisted = await reopened.read(node, handle, 0n, input.byteLength);
  return {
    ...mounted,
    persistedSize: persisted.byteLength,
    persistedFirst: persisted[0],
    persistedLast: persisted.at(-1),
  };
};

// Runs a program from OPFS until the exec cache holds it, then rewrites it
// from the page with contents of the same size after the guest set its time,
// as `touch -d` does: the guest must run the new contents.
const execCacheOpfs = async () => {
  const storage = await navigator.storage.getDirectory();
  await storage.removeEntry("exec-cache-test", { recursive: true }).catch(() => {});
  const directory = await storage.getDirectoryHandle("exec-cache-test", { create: true });
  const file = await directory.getFileHandle("busybox", { create: true });
  const write = async (bytes: Uint8Array<ArrayBuffer>) => {
    const writable = await file.createWritable();
    await writable.write(bytes);
    await writable.close();
  };

  const { machine, guest } = await bootGuest({
    // Cached, so that the file keeps its inode number across runs.
    devices: [fileSystemDevice(new BrowserFS(directory), { tag: "exec-cache", cache: true })],
  });
  try {
    const sh = async (script: string) => {
      const result = await collectProcess(await guest.spawn(["sh", "-c", script]));
      if (!result.status.success) throw new Error(`${script}: ${result.stderr}`);
      return result.stdout;
    };
    // The shell execs BusyBox rather than forking a child for a pipeline: a
    // forked child's exec runs in place, where compiling it again can cost
    // less than the successor a hit needs, so it would not hit.
    const banner = async () => (await sh("exec /s/busybox --help 2>&1")).slice(0, 10);
    // The kernel's exec cache counters.
    const hits = async () => {
      const text = new TextDecoder().decode(await guest.fs.readFile("/proc/wasm_exec_cache"));
      return Number(/^hits (\d+)$/m.exec(text)?.[1]);
    };

    // BusyBox, and a copy of the same size with another version digit.
    const a = await guest.fs.readFile("/bin/busybox");
    const b = new Uint8Array(a);
    const text = new TextDecoder("latin1").decode(a);
    for (let at = text.indexOf("BusyBox v"); at >= 0; at = text.indexOf("BusyBox v", at + 1)) {
      b[at + 9] = 0x37;
    }
    await write(new Uint8Array(a));
    // WebKit keeps lastModified in whole seconds: rewrite in a later one.
    const written = (await file.getFile()).lastModified;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.floor(written / 1000) * 1000 + 1010 - Date.now()),
    );
    await sh(
      "mkdir -p /s && mount -t virtiofs exec-cache /s && chmod 755 /s/busybox && " +
        "touch -d '2001-09-09 01:46:40' /s/busybox",
    );
    const runs = [await banner(), await banner()];
    const before = await hits();
    runs.push(await banner());
    const hit = (await hits()) > before;

    // Within the guest's attribute timeout, so only the exec's own stat
    // sees the change.
    await write(b);
    const modified = [written, (await file.getFile()).lastModified];
    const rewritten = await banner();
    // What the page and the guest's stat saw, for a failure to show.
    const seen = { modified, stat: await sh("stat -c '%s %Y %Z %i' /s/busybox") };
    return { runs, hit, rewritten, seen };
  } finally {
    await shutdown(guest);
  }
};

// Shares an OPFS directory into the guest as an application would, and runs
// a command on a pseudoterminal.
const sharedDirectoryTerminal = async () => {
  const storage = await navigator.storage.getDirectory();
  await storage.removeEntry("canonical-image-test", { recursive: true }).catch(() => {});
  const directory = await storage.getDirectoryHandle("canonical-image-test", { create: true });
  const input = await directory.getFileHandle("input.txt", { create: true });
  const writable = await input.createWritable();
  await writable.write("from the page\n");
  await writable.close();

  const { guest } = await bootGuest({
    devices: [fileSystemDevice(new BrowserFS(directory), { tag: "work" })],
  });
  let result;
  let terminal;
  try {
    await guest.fs.mkdir("/work");
    await guest.mount("work", "/work", { type: "virtiofs" });
    result = await guest.run([
      "sh",
      "-c",
      "uname -s; pwd; cat /work/input.txt; echo from the guest > /work/output.txt",
    ]);
    terminal = await guest.run(["sh", "-c", "test -t 0 && stty size"], {
      terminal: { rows: 30, columns: 100 },
    });
  } finally {
    await shutdown(guest);
  }
  const output = await (await directory.getFileHandle("output.txt")).getFile();
  const decoder = new TextDecoder();
  return {
    status: result.status,
    stdout: decoder.decode(result.stdout),
    stderr: decoder.decode(result.stderr),
    persisted: await output.text(),
    terminal: { status: terminal.status, stdout: decoder.decode(terminal.stdout) },
  };
};

// Each side owns its switch, just as it would in a separate tab. The only
// connection between them is a message carrying one Ethernet frame.
async function ethernetPeers() {
  const name = crypto.randomUUID();

  async function withPeer(address: string, use: (peer: Guest) => Promise<string>) {
    const link = new BroadcastChannel(name);
    const lan = ethernetNetwork();
    const port = lan.addPort((frame) => link.postMessage(frame));
    link.onmessage = ({ data }) => void port.send(data);
    try {
      const { guest } = await bootGuest({
        devices: [networkDevice(lan)],
        args: [`ip=${address}:::255.255.255.0:peer:eth0:off`],
      });
      try {
        return await use(guest);
      } finally {
        await shutdown(guest);
      }
    } finally {
      link.close();
      lan.close();
    }
  }

  return withPeer("192.0.2.20", async (server) => {
    await server.fs.writeTextFile("/tmp/greeting", "Hello from the other guest\n");
    const httpd = await server.run(["httpd", "-p", "8080", "-h", "/tmp"]);
    if (!httpd.status.success) throw new Error(new TextDecoder().decode(httpd.stderr));
    return withPeer("192.0.2.21", async (client) => {
      const result = await client.run([
        "wget",
        "-T",
        "5",
        "-qO-",
        "http://192.0.2.20:8080/greeting",
      ]);
      if (!result.status.success) throw new Error(new TextDecoder().decode(result.stderr));
      return new TextDecoder().decode(result.stdout);
    });
  });
}

export const hooks = {
  bootSmoke,
  openFile,
  opfsWorkerDiskRoundTrip,
  opfsWorkerDiskLocked,
  spawnStress,
  reuseReservations,
  execReservations,
  processReservations,
  remoteMemoryMetadata,
  startRemoteMemoryLifecycle,
  countRemoteMemoryLifecycleKernelThreads,
  runRemoteMemoryLifecycleBatch,
  closeRemoteMemoryLifecycle,
  schedulerHandoffStress,
  remoteMemoryBusy,
  remoteMemoryProtocol,
  posixSpawnHandoffStress,
  growWhileThreadsEnd,
  threadTraps,
  opfsVirtioFileSystem,
  opfsVirtioFileSystemGuest,
  execCacheOpfs,
  sharedDirectoryTerminal,
  ethernetPeers,
};
Object.assign(window, hooks);
