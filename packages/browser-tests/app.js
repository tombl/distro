import {
  MachinePanicError,
  blockDevice,
  bootConsole,
  bootMachine,
  consoleDevice,
  fileSystemDevice,
  gpuDevice,
  vsockDevice,
  workerDevice,
} from "lowland/machine";
import { guestAgent, MountFlags } from "lowland/guest";
import { BrowserFS } from "lowland/browser";
import { forwardInput } from "lowland/browser/input";
import { canvasSink } from "lowland/browser/display";
import { STATUS_PORT, decide, readStatus } from "/vm-test-protocol.js";

async function collectProcess(child) {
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

async function rootDevice() {
  const bytes = await rootfs;
  return blockDevice({
    capacity: bytes.byteLength,
    read(offset, target) {
      const source = bytes.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
  });
}

async function opfsDiskDevice(handle, capacity) {
  const worker = new Worker("/opfs-disk-worker.js", { type: "module" });
  const devicePromise = workerDevice(worker);
  worker.postMessage({
    handle,
    capacity,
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

// The root's disk is /dev/vda, so a scenario's own disks start at /dev/vdb.
async function bootGuest({ cpus = 1, devices = [] } = {}) {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus, plugins: [agent, await rootDevice(), ...devices] });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/vda", "/system", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs" });
  await guest.enterRoot("/system");
  return { guest, machine };
}

// Boots a guest, runs the scenario, and always shuts the machine down.
// Scenarios return plain JSON so specs assert on the result directly.
async function withGuest(scenario, options) {
  const { guest, machine } = await bootGuest(options);
  try {
    return await scenario(guest);
  } finally {
    machine.close();
    await machine.closed;
  }
}

globalThis.bootSmoke = () =>
  withGuest(async (guest) => {
    const result = await collectProcess(await guest.exec(["uname", "-a"]));
    return { ...result, machineClosed: true };
  });

// Shows an element whose input is recorded instead of sent to a guest.
globalThis.recordInput = () => {
  const element = document.body.appendChild(document.createElement("div"));
  element.style.cssText = "position: fixed; left: 100px; top: 50px; width: 200px; height: 100px";
  const reports = [];
  const recorder = (name) => ({
    send: (events) => events.length && reports.push([name, ...events]),
  });
  const stop = new AbortController();
  forwardInput(
    element,
    { keyboard: recorder("keyboard"), pointer: recorder("pointer"), touch: recorder("touch") },
    { signal: stop.signal },
  );
  globalThis.takeInput = () => reports.splice(0);
  globalThis.stopInput = () => stop.abort();
};

globalThis.framebuffer = async () => {
  const canvas = document.body.appendChild(document.createElement("canvas"));
  const pixel = (x, y) => [...canvas.getContext("2d").getImageData(x, y, 1, 1).data];
  const gpu = gpuDevice({ width: 640, height: 480, sink: canvasSink(canvas) });
  return withGuest(
    async (guest) => {
      // One blue, green, red, unused pixel, at x = 3 and y = 2 of 640.
      const draw = "printf '\\020\\200\\377\\000' | dd of=/dev/fb0 bs=4 seek=1283 conv=notrunc";
      // The screen is off until a program sets a mode or unblanks it.
      const unblank = "echo 0 > /sys/class/graphics/fb0/blank";
      const result = await collectProcess(await guest.exec(["sh", "-ec", `${draw}; ${unblank}`]));
      const deadline = performance.now() + 10_000;
      while (pixel(3, 2)[0] === 0 && performance.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const shown = {
        status: result.status,
        size: [canvas.width, canvas.height],
        drawn: pixel(3, 2),
        beside: pixel(4, 2),
        transposed: pixel(2, 3),
      };
      // What a page sees after its browser's GPU process crashed.
      canvas.getContext("2d").reset();
      const emptied = pixel(3, 2);
      canvas.dispatchEvent(new Event("contextrestored"));
      return { ...shown, emptied, restored: pixel(3, 2) };
    },
    { devices: [gpu] },
  );
};

globalThis.filesAndProcesses = () =>
  withGuest(async (guest) => {
    // What `await using` calls once esbuild or Babel compiled it.
    const dispose = (object) => object[Symbol.for("Symbol.asyncDispose")]();

    await guest.fs.writeTextFile("/tmp/a", "contents");
    await guest.fs.copyFile("/tmp/a", "/tmp/b");
    await guest.fs.truncate("/tmp/b", 4);
    const names = [];
    for await (const { name } of guest.fs.readDir("/tmp")) names.push(name);

    const file = await guest.fs.open("/tmp/b");
    const text = await new Response(file.readable).text();
    await dispose(file);

    const child = await guest.exec(["sleep", "1000"]);
    await dispose(child);
    return {
      names,
      text,
      path: await guest.fs.realPath("/tmp/b"),
      signal: (await child.status).signal,
    };
  });

globalThis.opfsWorkerDiskRoundTrip = async () => {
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
          await guest.exec([
            "sh",
            "-c",
            `until [ -b /dev/vdb ]; do sleep 0.1; done; printf '%s\\n' '${marker}' | dd of=/dev/vdb bs=512 conv=fsync 2>/dev/null`,
          ]),
        ),
      { devices: [first] },
    );
    // The worker must let go of the file before another one opens it.
    await first.virtio.closed;

    const second = await opfsDiskDevice(handle);
    const read = await withGuest(
      async (guest) =>
        collectProcess(
          await guest.exec([
            "sh",
            "-c",
            "until [ -b /dev/vdb ]; do sleep 0.1; done; dd if=/dev/vdb bs=512 count=1 2>/dev/null | head -n 1",
          ]),
        ),
      { devices: [second] },
    );
    return { marker, write, read };
  } finally {
    await directory.removeEntry(name);
  }
};

// A second worker opening a disk that is already open, as a second tab would,
// must surface the browser's own error rather than a generic worker failure.
globalThis.opfsWorkerDiskLocked = async () => {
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
    holder.postMessage({ handle, capacity: 1024 * 1024 });
    await held;
    const challenged = workerDevice(challenger);
    challenger.postMessage({ handle });
    try {
      await challenged;
      return { rejected: false };
    } catch (error) {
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

globalThis.spawnStress = () =>
  withGuest(async (guest) => {
    // One in-guest shell spawning a vfork+exec pair per iteration at full
    // burst rate, with no host round-trip pacing between iterations. This is
    // the workload that exhausts WebKit's shared-memory address-space budget
    // when spawns outpace its asynchronous reservation reclaim: paced
    // spawning passes everywhere, bursts are what break.
    const script = "i=0; while [ $i -lt 100 ]; do ls / >/dev/null || exit 1; i=$((i+1)); done";
    return collectProcess(await guest.exec(["sh", "-c", script]));
  });

// Counts the 4 GiB shared memories a fresh worker can still reserve: the
// renderer-wide budget Chromium checks when the guest allocates user memory.
async function memoryHeadroom() {
  const source = `const memories = [];
    try {
      while (memories.length < 1000)
        memories.push(new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true }));
    } catch {}
    postMessage(memories.length);`;
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const worker = new Worker(url);
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = reject;
    });
  } finally {
    worker.terminate();
    URL.revokeObjectURL(url);
  }
}

globalThis.execReservations = (depth) =>
  withGuest(async (guest) => {
    const before = await memoryHeadroom();
    // Each image execs the next, and the last waits for its stdin to close.
    const chain = 'n=$((n-1)); [ $n -gt 0 ] && exec sh -c "$S"; echo ready; read line || true';
    const child = await guest.exec(["env", `n=${depth}`, `S=${chain}`, "sh", "-c", chain]);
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
    // never collects, so the chain held one reservation per exec. A worker
    // that ended a moment ago may still be giving its reservation back.
    const deadline = performance.now() + 10_000;
    let during = await memoryHeadroom();
    while (before - during > 2 && performance.now() < deadline) during = await memoryHeadroom();
    await child.stdin.close();
    while (await read());
    return { before, during, status: await child.status, stdout, stderr: await stderr };
  });

globalThis.remoteMemoryMetadata = () =>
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
      return collectProcess(await guest.exec(["sh", "-c", script]));
    },
    { cpus: 1 },
  );

let lifecycleGuest;

globalThis.startRemoteMemoryLifecycle = async () => {
  if (lifecycleGuest) throw new Error("remote-memory lifecycle guest is already running");
  lifecycleGuest = await bootGuest();
};

globalThis.runRemoteMemoryLifecycleBatch = async (batch, iterations) => {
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
  return collectProcess(await lifecycleGuest.guest.exec(["sh", "-c", script]));
};

globalThis.closeRemoteMemoryLifecycle = async () => {
  if (!lifecycleGuest) return;
  const { machine } = lifecycleGuest;
  lifecycleGuest = undefined;
  machine.close();
  await machine.closed;
};

async function fetchBytes(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`failed to load ${path}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

const bootInitramfs = fetchBytes("/boot.cpio");

async function runInstalledSystem(path, cpus) {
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
  // on STATUS_PORT before powering off, exactly as under run-test.js.
  let output = "";
  const decoder = new TextDecoder();
  const outputStream = () =>
    new WritableStream({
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

  let status;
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
    plugins: [bootConsole(outputStream()), root, consoleDevice(input, outputStream()), vsock],
    initcpio,
  });
  const stop = await machine.closed.then(
    () => "poweroff",
    (error) => (error instanceof MachinePanicError ? "panic" : { error }),
  );
  const { outcome, reason } = decide(status, stop);
  if (outcome !== "pass") throw new Error(`${outcome}: ${reason}\n${output}`);
}

globalThis.schedulerHandoffStress = () => runInstalledSystem("/scheduler-handoff.erofs", 2);

globalThis.remoteMemoryProtocol = () => runInstalledSystem("/remote-vm.erofs", 2);

globalThis.posixSpawnHandoffStress = () => runInstalledSystem("/posix-spawn-stress.erofs", 1);

globalThis.growWhileThreadsEnd = () => runInstalledSystem("/grow-while-threads-end.erofs", 4);

globalThis.opfsVirtioFileSystem = async () => {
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
  const node = await reopened.lookup(reopened.root, "renamed");
  const handle = await reopened.open(node, 0);
  const persisted = await reopened.read(node, handle, 0n, input.length);
  const movedDirectory = await reopened.lookup(reopened.root, "moved-directory");
  const nestedNode = await reopened.lookup(movedDirectory, "nested");
  const nestedHandle = await reopened.open(nestedNode, 0);
  const nestedPersisted = await reopened.read(nestedNode, nestedHandle, 0n, 5);
  await filesystem.setattr(created.node, {
    mtime: { seconds: 123n, nanoseconds: 456_000_000 },
  });
  const stat = await filesystem.getattr(created.node);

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
  const externalReplacement = await filesystem.lookup(filesystem.root, "external-identity");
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
  const renamed = await filesystem.lookup(filesystem.root, "rename-destination");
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

globalThis.opfsVirtioFileSystemGuest = async () => {
  const storage = await navigator.storage.getDirectory();
  await storage.removeEntry("virtio-fs-guest-test", { recursive: true }).catch(() => {});
  const directory = await storage.getDirectoryHandle("virtio-fs-guest-test", { create: true });
  const filesystem = new BrowserFS(directory);
  const input = new Uint8Array(256 * 1024);
  for (let index = 0; index < input.length; index += 1) input[index] = index % 251;

  const mounted = await withGuest(
    async (guest) => {
      const mount = await collectProcess(
        await guest.exec([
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
  const node = await reopened.lookup(reopened.root, "persistent");
  const handle = await reopened.open(node, 0);
  const persisted = await reopened.read(node, handle, 0n, input.byteLength);
  return {
    ...mounted,
    persistedSize: persisted.byteLength,
    persistedFirst: persisted[0],
    persistedLast: persisted.at(-1),
  };
};
