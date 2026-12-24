import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  blockDevice,
  type BlockStorage,
  fileSystemDevice,
  memoryStorage,
} from "../../src/devices/index.ts";
import { bootMachine, type Device } from "../../src/machine/index.ts";
import { type Guest, guestAgent, MountFlags, SystemError } from "../../src/guest/index.ts";
import { NodeFS } from "../../src/node/index.ts";
import { ext4_rootfs } from "./assets.ts";
import { mountRoot, rootDevice } from "./system.ts";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const errno = (code: string) => (error: unknown) =>
  error instanceof SystemError && error.code === code;

async function boot(t: TestContext, devices: readonly Device[]) {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: 1, devices: [...devices, agent] });
  t.after(() => machine[Symbol.asyncDispose]());
  return { agent, machine, guest: await agent.init(machine) };
}

/** A copy of the ext4 test system the guest may write. */
const ext4_disk = () => new Uint8Array(ext4_rootfs);
const writable = (disk: Uint8Array) =>
  blockDevice(memoryStorage(disk, { writable: true }), { serial: "data" });
const read_only = (disk: Uint8Array) => blockDevice(memoryStorage(disk), { serial: "data" });

/** Whether an ext4 image's journal needs recovery: EXT4_FEATURE_INCOMPAT_RECOVER. */
function needs_recovery(disk: Uint8Array) {
  return (new DataView(disk.buffer, disk.byteOffset + 1024).getUint32(0x60, true) & 0x4) !== 0;
}

/** Mounts the ext4 disk as the root. */
async function enter_ext4(guest: Guest) {
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/disk/by-id/virtio-data", "/system", { type: "ext4" });
  await guest.enterRoot("/system");
}

/** Mounts the ext4 disk read-only at /data, without leaving the initramfs. */
async function mount_data_read_only(guest: Guest) {
  await guest.fs.mkdir("/data");
  await guest.mount("/dev/disk/by-id/virtio-data", "/data", {
    type: "ext4",
    flags: MountFlags.RDONLY,
  });
}

/** Reads `path` back from a clean ext4 `disk`, which read-only storage requires. */
async function read_back(t: TestContext, disk: Uint8Array, path: string) {
  const { guest } = await boot(t, [read_only(disk)]);
  await mount_data_read_only(guest);
  return guest.fs.readTextFile(join("/data", path));
}

test("guest", async (t) => {
  const { agent, machine, guest } = await boot(t, [rootDevice()]);
  await mountRoot(guest);

  await t.test("vsock listeners share the guest device and release their port", async () => {
    const listen = () => agent.vsock.listen(7000, () => {});
    const first = listen();
    assert.throws(listen, /already bound/);
    first.close();
    await first.finished;
    const next = listen();
    next.close();
    await next.finished;
  });

  await t.test("runs and collects a command", async () => {
    const result = await guest.run(["sh", "-c", "printf output; printf error >&2; exit 7"]);
    assert.deepEqual(result.status, { success: false, code: 7, signal: null });
    assert.equal(decode(result.stdout), "output");
    assert.equal(decode(result.stderr), "error");
  });

  await t.test("closes stdin for a collected command", async () => {
    const result = await guest.run(["cat"]);
    assert.deepEqual(result.status, { success: true, code: 0, signal: null });
    assert.equal(result.stdout.byteLength, 0);
    assert.equal(result.stderr.byteLength, 0);
  });

  await t.test("enters a writable overlay root", async () => {
    await guest.fs.writeTextFile("/etc/overlay-write-test", "writable\n");
    assert.equal(await guest.fs.readTextFile("/etc/overlay-write-test"), "writable\n");
    assert.match(await guest.fs.readTextFile("/proc/mounts"), /^overlay \/ overlay rw/m);
    const result = await guest.run(["readlink", "/proc/self/root"]);
    assert.equal(decode(result.stdout), "/\n");
  });

  await t.test("moves /proc, /sys and /dev into the root", async () => {
    const result = await guest.run([
      "sh",
      "-c",
      "test -c /dev/ptmx && grep -q ' /dev/pts devpts ' /proc/mounts && " +
        "grep -q ' /sys sysfs ' /proc/mounts && grep -q ' /proc proc ' /proc/mounts",
    ]);
    assert.deepEqual(
      result.status,
      { success: true, code: 0, signal: null },
      decode(result.stderr),
    );
  });

  await t.test("reconnects to a guest after a disconnect", async () => {
    const file = await guest.fs.open("/etc/overlay-write-test");
    guest.disconnect();
    await assert.rejects(guest.run(["true"]));
    await assert.rejects(file.read(new Uint8Array(16)));
    // The guest kept running, with the root it entered.
    const again = await agent.connect(machine);
    assert.equal(await again.fs.readTextFile("/etc/overlay-write-test"), "writable\n");
    assert.equal((await again.run(["true"])).status.success, true);
  });
});

test("init leaves the guest on its initramfs", async (t) => {
  const { guest } = await boot(t, []);
  // The agent is still /init, and the initramfs has nothing else to run.
  assert.equal((await guest.fs.stat("/init")).isFile, true);
  await assert.rejects(guest.spawn(["sh"]), errno("ENOENT"));
  const mounts = await guest.fs.readTextFile("/proc/mounts");
  assert.match(mounts, /^proc \/proc proc /m);
  assert.match(mounts, /^sysfs \/sys sysfs /m);
  assert.match(mounts, /^devpts \/dev\/pts devpts /m);
  await guest.fs.mkdir("/scratch");
  await guest.mount("tmpfs", "/scratch", { type: "tmpfs", data: "size=1m" });
  assert.match(
    await guest.fs.readTextFile("/proc/mounts"),
    /^tmpfs \/scratch tmpfs rw.*size=1024k/m,
  );
  await assert.rejects(
    guest.fs.writeFile("/scratch/file", new Uint8Array(2 * 1024 ** 2)),
    errno("ENOSPC"),
  );
  await guest.fs.remove("/scratch/file");
  await guest.fs.writeFile("/scratch/file", new Uint8Array(1024 ** 2));
});

test("errors name what failed", async (t) => {
  const { guest } = await boot(t, []);
  const message = (expected: string) => (error: unknown) =>
    error instanceof SystemError && error.message === expected;
  await assert.rejects(guest.spawn(["nosuch"]), message('ENOENT: spawn "nosuch" "/"'));
  await assert.rejects(
    guest.spawn(["/init"], { cwd: "/nope" }),
    message('ENOENT: spawn "/init" "/nope"'),
  );
  await guest.fs.mkdir("/twice");
  await assert.rejects(guest.fs.mkdir("/twice"), message('EEXIST: mkdirat "/twice"'));
  await assert.rejects(guest.fs.readFile("/nope"), message('ENOENT: openat "/nope"'));
  await assert.rejects(
    guest.mount("none", "/nope", { type: "tmpfs" }),
    message('ENOENT: mount "none" "/nope" "tmpfs"'),
  );
  // A string has a length and iterates, so it would run a program called "u".
  await assert.rejects(guest.run("uname -a" as never), /argv must be an array/);
  await assert.rejects(guest.fs.writeFile("/text", "hi" as never), /use writeTextFile/);
});

test("enters a read-only root with its own mounts", async (t) => {
  const { guest } = await boot(t, [rootDevice()]);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/disk/by-id/virtio-root", "/system", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs" });
  await guest.enterRoot("/system");
  const mounts = await guest.fs.readTextFile("/proc/mounts");
  assert.match(mounts, /^\/dev\/disk\/by-id\/virtio-root \/ erofs ro/m);
  assert.match(mounts, /^tmpfs \/tmp tmpfs rw/m);
  const result = await guest.run(["sh", "-c", "echo entered > /tmp/custom && cat /tmp/custom"]);
  assert.equal(decode(result.stdout), "entered\n");
});

test("refuses to enter something that is not a root", async (t) => {
  const { guest } = await boot(t, []);
  await guest.fs.mkdir("/system");
  // The moves all succeed, but pivot_root needs a mount point. Roll
  // back all three, including proc, before returning the error.
  for (const name of ["dev", "sys", "proc"]) await guest.fs.mkdir(`/system/${name}`);
  await assert.rejects(guest.enterRoot("/system"), errno("EBUSY"));
  await guest.fs.stat("/dev/null");
  await guest.fs.stat("/sys/block");
  await guest.fs.stat("/proc/self");
  // A mount without /dev, /proc or /sys to move into.
  await guest.mount("tmpfs", "/system", { type: "tmpfs" });
  await assert.rejects(guest.enterRoot("/system"), errno("ENOENT"));
  // The guest is still where it was.
  assert.equal((await guest.fs.stat("/init")).isFile, true);
  assert.match(await guest.fs.readTextFile("/proc/mounts"), /^sysfs \/sys sysfs /m);
});

test("moves /proc and /sys through symlinks inside the new root", async (t) => {
  const { guest } = await boot(t, [writable(ext4_disk())]);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/disk/by-id/virtio-data", "/system", { type: "ext4" });
  await guest.fs.mkdir("/system/kernel/proc", { recursive: true });
  await guest.fs.mkdir("/system/kernel/sys", { recursive: true });
  // An absolute symlink, and a relative one that climbs past the root.
  // Resolved from the initramfs, each names a directory there.
  await guest.fs.remove("/system/proc", { recursive: true });
  await guest.fs.symlink("/kernel/proc", "/system/proc");
  await guest.fs.remove("/system/sys", { recursive: true });
  await guest.fs.symlink("../../../kernel/sys", "/system/sys");
  await guest.fs.mkdir("/kernel/proc", { recursive: true });
  await guest.fs.mkdir("/kernel/sys", { recursive: true });

  await guest.enterRoot("/system");
  const mounts = await guest.fs.readTextFile("/proc/mounts");
  assert.match(mounts, /^proc \/kernel\/proc proc /m);
  assert.match(mounts, /^sysfs \/kernel\/sys sysfs /m);
  assert.equal((await guest.fs.lstat("/proc")).isSymlink, true);
  const sectors = await guest.fs.readTextFile("/sys/block/vda/size");
  assert.equal(sectors, `${ext4_rootfs.byteLength / 512}\n`);
});

test("shutdown syncs and unmounts a writable ext4 root", async (t) => {
  const disk = ext4_disk();
  const { guest } = await boot(t, [writable(disk)]);
  await enter_ext4(guest);
  await guest.fs.writeTextFile("/persistent-write-test", "writable\n");
  assert.match(
    await guest.fs.readTextFile("/proc/mounts"),
    /^\/dev\/disk\/by-id\/virtio-data \/ ext4 rw/m,
  );
  assert.deepEqual(await guest.shutdown(), { reason: "poweroff" });
  assert.equal(needs_recovery(disk), false);
  assert.equal(await read_back(t, disk, "/persistent-write-test"), "writable\n");
});

test("read-only storage is never written, even beneath an overlay", async (t) => {
  const disk = ext4_disk();
  const original = disk.slice();
  const { guest } = await boot(t, [read_only(disk)]);
  await mount_data_read_only(guest);
  assert.match(
    await guest.fs.readTextFile("/proc/mounts"),
    /^\/dev\/disk\/by-id\/virtio-data \/data ext4 ro/m,
  );
  await assert.rejects(guest.fs.writeTextFile("/data/read-only-write-test", "x"), errno("EROFS"));

  await guest.fs.mkdir("/rw");
  await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
  await guest.fs.mkdir("/rw/upper");
  await guest.fs.mkdir("/rw/work");
  await guest.fs.mkdir("/merged");
  await guest.mount("overlay", "/merged", {
    type: "overlay",
    data: "lowerdir=/data,upperdir=/rw/upper,workdir=/rw/work",
  });
  await guest.fs.writeTextFile("/merged/etc/overlay-write-test", "writable\n");
  assert.equal(await guest.fs.readTextFile("/merged/etc/overlay-write-test"), "writable\n");
  await guest.fs.sync();
  assert.deepEqual(await guest.shutdown(), { reason: "poweroff" });
  assert.deepEqual(disk, original);
});

test("mounts a shared directory, and as an overlay's lower layer", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "guest-share-overlay-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "host.txt"), "from the host\n");
  const { guest } = await boot(t, [fileSystemDevice(new NodeFS(directory), { tag: "share" })]);
  await guest.fs.mkdir("/host");
  await guest.mount("share", "/host", { type: "virtiofs" });
  await guest.fs.writeTextFile("/host/direct.txt", "through virtiofs\n");

  await guest.fs.mkdir("/rw");
  await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
  await guest.fs.mkdir("/rw/upper");
  await guest.fs.mkdir("/rw/work");
  await guest.fs.mkdir("/share");
  await guest.mount("overlay", "/share", {
    type: "overlay",
    data: "lowerdir=/host,upperdir=/rw/upper,workdir=/rw/work",
  });
  assert.equal(await guest.fs.readTextFile("/share/host.txt"), "from the host\n");
  await guest.fs.writeTextFile("/share/host.txt", "from the guest\n");
  await guest.fs.writeTextFile("/share/guest.txt", "new\n");
  assert.equal(await guest.fs.readTextFile("/share/host.txt"), "from the guest\n");
  assert.match(await guest.fs.readTextFile("/proc/mounts"), /^overlay \/share overlay rw/m);
  assert.deepEqual(await guest.shutdown(), { reason: "poweroff" });

  assert.equal(await readFile(join(directory, "direct.txt"), "utf8"), "through virtiofs\n");
  assert.equal(await readFile(join(directory, "host.txt"), "utf8"), "from the host\n");
  await assert.rejects(readFile(join(directory, "guest.txt")), { code: "ENOENT" });
});

test("a machine stopped without shutdown leaves a journal only writable storage replays", async (t) => {
  const disk = ext4_disk();
  {
    const { machine, guest } = await boot(t, [writable(disk)]);
    await guest.fs.mkdir("/data");
    await guest.mount("/dev/disk/by-id/virtio-data", "/data", { type: "ext4" });
    await guest.fs.writeTextFile("/data/unclean-write-test", "journaled\n");
    await guest.fs.sync();
    await machine[Symbol.asyncDispose]();
    assert.deepEqual(await machine.exited, { reason: "kill" });
  }
  assert.equal(needs_recovery(disk), true);
  const dirty = disk.slice();
  {
    const { guest } = await boot(t, [read_only(disk)]);
    await assert.rejects(mount_data_read_only(guest), errno("EROFS"));
  }
  assert.deepEqual(disk, dirty);
  const { guest } = await boot(t, [writable(disk)]);
  await guest.fs.mkdir("/data");
  await guest.mount("/dev/disk/by-id/virtio-data", "/data", { type: "ext4" });
  assert.equal(await guest.fs.readTextFile("/data/unclean-write-test"), "journaled\n");
});

test("shutdown unmounts every filesystem, however many there are", async (t) => {
  const data = ext4_disk();
  const { guest } = await boot(t, [rootDevice(), writable(data)]);
  await mountRoot(guest);
  // More mounts than a fixed-size table would hold, without 300 processes.
  await guest.fs.mkdir("/t");
  for (let i = 1; i <= 300; i++) {
    await guest.fs.mkdir(`/t/${i}`);
    await guest.mount("t", `/t/${i}`, { type: "tmpfs" });
  }
  // The data disk is mounted from inside the guest, unknown to the host.
  const result = await guest.run([
    "sh",
    "-c",
    "mkdir /data && mount -t ext4 /dev/disk/by-id/virtio-data /data && echo kept > /data/marker && grep -c . /proc/mounts",
  ]);
  assert.equal(result.status.success, true, decode(result.stderr));
  assert.ok(Number(decode(result.stdout)) > 300);
  assert.equal(needs_recovery(data), true);
  assert.deepEqual(await guest.shutdown(), { reason: "poweroff" });
  assert.equal(needs_recovery(data), false);
  assert.equal(await read_back(t, data, "/marker"), "kept\n");
});

test("disks are named by serial, whatever order they are attached in", async (t) => {
  for (const devices of [
    [rootDevice(), writable(ext4_disk())],
    [writable(ext4_disk()), rootDevice()],
  ]) {
    const { guest } = await boot(t, devices);
    await mountRoot(guest);
    // Programs in the guest use the same names, after entering the root.
    const result = await guest.run([
      "sh",
      "-ec",
      "mkdir /data; mount -t ext4 /dev/disk/by-id/virtio-data /data; test -x /data/bin/busybox; ls /dev/disk/by-id",
    ]);
    assert.equal(result.status.success, true, decode(result.stderr));
    assert.equal(decode(result.stdout), "virtio-data\nvirtio-root\n");
  }
});

test("programs can open their own standard files by name", async (t) => {
  const { guest } = await boot(t, [rootDevice()]);
  await mountRoot(guest);
  const script = "cat /dev/stdin /dev/fd/0; echo out > /dev/stdout; echo err > /dev/stderr";
  const result = await guest.run(["sh", "-ec", script], { input: "in\n" });
  assert.equal(decode(result.stdout), "in\nout\n");
  assert.equal(decode(result.stderr), "err\n");
  assert.equal(result.status.success, true);
});

test("refuses disks that share a serial", async (t) => {
  const disk = new Uint8Array(4096);
  await assert.rejects(boot(t, [read_only(disk), read_only(disk)]), /have the same serial, data/);
});

test("links a disk only if it has a serial, which may use any character allowed", async (t) => {
  const storage = memoryStorage(new Uint8Array(4096));
  const serial = "Disk_0#+.:=@-";
  const { guest } = await boot(t, [blockDevice(storage), blockDevice(storage, { serial })]);
  assert.equal(await guest.fs.readTextFile("/sys/block/vda/serial"), "");
  const links: string[] = [];
  for await (const { name } of guest.fs.readDir("/dev/disk/by-id")) links.push(name);
  assert.deepEqual(links, [`virtio-${serial}`]);
  assert.equal(await guest.fs.readLink(`/dev/disk/by-id/${links[0]}`), "../../vdb");
});

test("a machine stopped before the agent is ready does not wait for it", async () => {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: 1, devices: [agent] });
  const disposed = machine[Symbol.asyncDispose]();
  await assert.rejects(agent.init(machine));
  await disposed;
  assert.deepEqual(await machine.exited, { reason: "kill" });
});

test("a shutdown stuck in host storage ends in a kill", async (t) => {
  const disk = ext4_disk();
  const stuck = Promise.withResolvers<void>();
  let hang = false;
  const storage: BlockStorage = {
    ...memoryStorage(disk, { writable: true }),
    flush() {
      if (hang) return stuck.promise;
    },
  };
  const { machine, guest } = await boot(t, [blockDevice(storage, { serial: "data" })]);
  await enter_ext4(guest);
  await guest.fs.writeTextFile("/close-sync-test", "stuck\n");
  hang = true;
  const started = performance.now();
  assert.deepEqual(await guest.shutdown({ timeoutMs: 1000 }), { reason: "kill" });
  assert.ok(performance.now() - started < 5000);

  // The abandoned flush failing later reaches the finished machine as a no-op.
  stuck.reject(new Error("late flush failure"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(await machine.exited, { reason: "kill" });
});

test("probes hundreds of block devices", async (t) => {
  // Each virtio device takes an irq for config changes and one per queue.
  const empty = new Uint8Array(4096);
  const { guest } = await boot(
    t,
    Array.from({ length: 200 }, () => blockDevice(memoryStorage(empty))),
  );
  let disks = 0;
  for await (const { name } of guest.fs.readDir("/sys/block")) {
    if (name.startsWith("vd")) disks++;
  }
  assert.equal(disks, 200);
});

test("renames and replaces directories that came from the image", async (t) => {
  const { guest } = await boot(t, [rootDevice()]);
  await mountRoot(guest);
  const list = async (path: string) => {
    const names = [];
    for await (const { name } of guest.fs.readDir(path)) names.push(name);
    return names.sort();
  };
  const contents = await list("/etc");
  assert.notEqual(contents.length, 0);

  // rename(2) itself: mv would hide its failure by copying the tree.
  await guest.fs.rename("/etc", "/renamed");
  assert.deepEqual(await list("/renamed"), contents);
  assert.equal((await list("/")).includes("etc"), false);

  // The image's files must not show through a new directory of that name.
  await guest.fs.mkdir("/etc");
  assert.deepEqual(await list("/etc"), []);
});
