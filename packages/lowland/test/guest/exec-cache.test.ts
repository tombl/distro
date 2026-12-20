import assert from "node:assert/strict";
import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { exec_cache_stats } from "../../src/machine/exec-cache.ts";
import {
  bootMachine,
  fileSystemDevice,
  type BootMachineOptions,
  type Machine,
} from "../../src/machine/index.ts";
import type { MachinePlugin } from "../../src/machine/plugin.ts";
import { guestAgent, type GuestAgent, type Mount } from "../../src/guest/index.ts";
import { NodeFS } from "../../src/node/index.ts";
import { ext4_root_mount, getdents_inode } from "./assets.ts";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function boot(
  t: TestContext,
  mounts: Mount[],
  options: Partial<BootMachineOptions> = {},
  plugins: readonly MachinePlugin[] = [],
) {
  const guest = guestAgent({ mounts });
  const machine = await bootMachine({ cpus: 2, ...options, plugins: [...plugins, guest] });
  t.after(async () => {
    machine.kill();
    await machine.exited;
  });
  return { guest, machine };
}

/** Runs a shell script in the guest; fails the test if it fails. */
async function sh(guest: GuestAgent, script: string): Promise<string> {
  const { status, stdout, stderr } = await guest.run(["sh", "-c", script]);
  assert.equal(status.code, 0, `${script}\n${decode(stderr)}${decode(stdout)}`);
  return decode(stdout);
}

/**
 * Two programs of the same size that tell themselves apart: BusyBox, and
 * BusyBox with another version digit in its banner. Each runs as
 * `<dir>/busybox`, and `which()` reads the banner back.
 */
async function variants(guest: GuestAgent) {
  const a = await guest.fs.readFile("/bin/busybox");
  const at = Buffer.from(a).indexOf("BusyBox v");
  assert.ok(at > 0);
  const b = new Uint8Array(a);
  // Every copy of the banner, whichever --help prints.
  for (let i = at; i >= 0; i = Buffer.from(a).indexOf("BusyBox v", i + 1)) b[i + 9] = 0x37;
  const banner = (bytes: Uint8Array) => decode(bytes.subarray(at, at + 10));
  await guest.fs.mkdir("/x");
  await guest.fs.writeFile("/x/a", a, { mode: 0o755 });
  await guest.fs.writeFile("/x/b", b, { mode: 0o755 });
  // A fixed time to restore after each rewrite.
  await sh(guest, "touch -d '2001-09-09 01:46:40' /x/ref");
  return { a: banner(a), b: banner(b), bytes: { a, b } };
}

/**
 * The banner the program at `path` (named busybox) prints. The shell execs
 * it rather than forking a child for a pipeline: a forked child's exec runs
 * in place, where compiling BusyBox again can cost less than the successor a
 * hit needs, so it would not hit.
 */
async function which(guest: GuestAgent, path: string): Promise<string> {
  const out = await sh(guest, `exec "${path}" --help 2>&1`);
  return out.slice(0, 10);
}

function stats(machine: Machine) {
  const found = exec_cache_stats(machine);
  assert.ok(found);
  return found;
}

/**
 * Runs the program at `path` until the cache holds it, which for an image
 * the size of BusyBox is its second run, and returns the banner the cached
 * image printed.
 */
async function cache(guest: GuestAgent, machine: Machine, path: string): Promise<string> {
  const first = await which(guest, path);
  assert.equal(await which(guest, path), first);
  const hits = stats(machine).hits;
  assert.equal(await which(guest, path), first);
  assert.ok(stats(machine).hits > hits, `${path} is cached`);
  return first;
}

/** Runs a command three times, the last from the cache: the results must agree. */
async function thrice(guest: GuestAgent, machine: Machine, argv: string[]) {
  const results = [];
  let hits = 0;
  for (let run = 0; run < 3; run++) {
    hits = stats(machine).hits;
    const { status, stdout, stderr } = await guest.run(argv);
    results.push({ code: status.code, stdout: decode(stdout), stderr: decode(stderr) });
  }
  assert.ok(stats(machine).hits > hits, `${argv.join(" ")} ran from the cache`);
  assert.deepEqual(results[1], results[0]);
  assert.deepEqual(results[2], results[0]);
  return results[0]!;
}

test("an executable under 256 KiB never calls compile_cached", async (t) => {
  const { guest, machine } = await boot(t, [ext4_root_mount()]);
  assert.ok(getdents_inode.byteLength < 256 * 1024);
  await guest.fs.writeFile("/small", getdents_inode, { mode: 0o755 });
  const before = stats(machine);
  const { status, stderr } = await guest.run(["/small", "/", ".", "/"]);
  assert.equal(status.code, 0, decode(stderr));
  assert.deepEqual(stats(machine), before);
});

test("a cached image runs again without compiling", async (t) => {
  const { guest, machine } = await boot(t, [ext4_root_mount()]);
  const v = await variants(guest);
  await sh(guest, "mkdir -p /d && cp /x/a /d/busybox");
  const first = stats(machine);
  assert.equal(await which(guest, "/d/busybox"), v.a);
  assert.equal(stats(machine).inserts, first.inserts, "a first run leaves no image behind");
  assert.equal(await which(guest, "/d/busybox"), v.a);
  const before = stats(machine);
  assert.equal(await which(guest, "/d/busybox"), v.a);
  const after = stats(machine);
  assert.ok(after.hits > before.hits, "the third run hits");
  assert.equal(after.inserts, before.inserts, "and inserts nothing new");
});

test("rewriting a file in place, with its times restored, runs the new contents", async (t) => {
  // ext4, writable: the change cookie moves even when the times do not.
  const { guest, machine } = await boot(t, [ext4_root_mount()]);
  const v = await variants(guest);
  await sh(guest, "mkdir -p /d && cp /x/a /d/busybox && touch -r /x/ref /d/busybox");
  assert.equal(await cache(guest, machine, "/d/busybox"), v.a);
  await sh(guest, "cat /x/b > /d/busybox && touch -r /x/ref /d/busybox");
  assert.equal(await which(guest, "/d/busybox"), v.b);
});

test("rename over and unlink then recreate run the new file", async (t) => {
  const { guest, machine } = await boot(t, [ext4_root_mount()]);
  const v = await variants(guest);
  await sh(guest, "mkdir -p /d && cp /x/a /d/busybox");
  assert.equal(await cache(guest, machine, "/d/busybox"), v.a);
  await sh(guest, "cp /x/b /d/new && touch -r /d/busybox /d/new && mv /d/new /d/busybox");
  assert.equal(await which(guest, "/d/busybox"), v.b);
  await sh(guest, "rm /d/busybox && cp /x/a /d/busybox && touch -r /x/b /d/busybox");
  assert.equal(await which(guest, "/d/busybox"), v.a);
});

test("an overlay copy-up runs the upper file", async (t) => {
  const { guest, machine } = await boot(t, [ext4_root_mount()]);
  const v = await variants(guest);
  // A lower file of its own, in an overlay mounted here, so that copy-up
  // comes from a file the cache has seen.
  await sh(
    guest,
    "mkdir -p /o/l /o/u /o/w /o/m && cp /x/a /o/l/busybox && touch -r /x/ref /o/l/busybox && " +
      "mount -t overlay overlay -o lowerdir=/o/l,upperdir=/o/u,workdir=/o/w /o/m",
  );
  assert.equal(await cache(guest, machine, "/o/m/busybox"), v.a);
  await sh(guest, "cat /x/b > /o/m/busybox && touch -r /x/ref /o/m/busybox");
  assert.equal(await which(guest, "/o/m/busybox"), v.b);
  await sh(guest, "umount /o/m");
});

test("a remounted filesystem does not reuse the old mount's images", async (t) => {
  const { guest, machine } = await boot(t, [ext4_root_mount()]);
  const v = await variants(guest);
  // A fresh tmpfs can reuse the device number and inode numbers.
  await sh(
    guest,
    "mkdir -p /t && mount -t tmpfs t /t && cp /x/a /t/busybox && touch -r /x/ref /t/busybox",
  );
  assert.equal(await cache(guest, machine, "/t/busybox"), v.a);
  await sh(
    guest,
    "umount /t && mount -t tmpfs t /t && cp /x/b /t/busybox && touch -r /x/ref /t/busybox",
  );
  assert.equal(await which(guest, "/t/busybox"), v.b);
  await sh(guest, "umount /t");
});

test("another mount of the same filesystem runs from its images", async (t) => {
  const { guest, machine } = await boot(t, [ext4_root_mount()]);
  const v = await variants(guest);
  await sh(guest, "mkdir -p /d /b && cp /x/a /d/busybox && mount --bind /d /b");
  assert.equal(await cache(guest, machine, "/d/busybox"), v.a);
  // A bind mount, as a job's own mount namespace would have, is a new
  // mount of the same filesystem: its key is the same.
  const before = stats(machine);
  assert.equal(await which(guest, "/b/busybox"), v.a);
  const after = stats(machine);
  assert.ok(after.hits > before.hits, "the bind mount's path hits");
  assert.equal(after.inserts, before.inserts, "and inserts nothing");
  await sh(guest, "umount /b");
});

test("a file the host changes on an uncached shared filesystem runs the new contents", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lowland-exec-cache-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filesystem = new NodeFS(directory);
  const { guest, machine } = await boot(t, [ext4_root_mount()], {}, [
    fileSystemDevice(filesystem, { tag: "shared", cache: false }),
  ]);
  const v = await variants(guest);
  const file = join(directory, "busybox");
  await writeFile(file, v.bytes.a, { mode: 0o755 });
  const times = await stat(file);
  await guest.fs.mkdir("/s");
  await guest.mount("shared", "/s", { type: "virtiofs" });
  // The device numbers inodes by its node ids, and a file the guest forgets
  // comes back with a new one, so a program no process holds runs under a
  // new key each time. Hold it, as a running copy would.
  const holder = await guest.spawn(["sh", "-c", "exec 3</s/busybox; exec sleep 600"]);
  assert.equal(await cache(guest, machine, "/s/busybox"), v.a);
  // Same size and mtime, written behind the guest's back.
  await writeFile(file, v.bytes.b);
  await utimes(file, times.atime, times.mtime);
  // And the new contents are cached under their own key.
  assert.equal(await cache(guest, machine, "/s/busybox"), v.b);
  // An overlay whose lower layer is the shared filesystem.
  await sh(
    guest,
    "mkdir -p /ou /ow /om && mount -t overlay overlay -o lowerdir=/s,upperdir=/ou,workdir=/ow /om",
  );
  assert.equal(await cache(guest, machine, "/om/busybox"), v.b);
  await writeFile(file, v.bytes.a);
  await utimes(file, times.atime, times.mtime);
  assert.equal(await which(guest, "/om/busybox"), v.a);
  await sh(guest, "umount /om");
  await holder.kill("SIGKILL");
  await holder.status;
  await guest.unmount("/s");
});

test("a file the host changes within the attribute timeout runs the new contents", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lowland-exec-cache-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // Cached: the guest keeps attributes for a second, and the kernel's key
  // must not come from them.
  const { guest, machine } = await boot(t, [ext4_root_mount()], {}, [
    fileSystemDevice(new NodeFS(directory), { tag: "shared", cache: true }),
  ]);
  const v = await variants(guest);
  const file = join(directory, "busybox");
  await writeFile(file, v.bytes.a, { mode: 0o755 });
  const times = await stat(file);
  await guest.fs.mkdir("/s");
  await guest.mount("shared", "/s", { type: "virtiofs" });
  assert.equal(await cache(guest, machine, "/s/busybox"), v.a);
  // Repeat with a shorter replacement. An empty Wasm custom section makes
  // the old file longer without changing the program.
  for (const padding of [[], [0, 1, 0]]) {
    const original = Buffer.concat([v.bytes.a, Uint8Array.from(padding)]);
    await writeFile(file, original);
    await utimes(file, times.atime, new Date(times.mtimeMs + padding.length * 1000));
    await sh(guest, "/s/busybox true");
    // The guest stats the file, the host rewrites it with a new time, and the
    // guest runs it, all within the second its attributes stay cached.
    const child = await guest.spawn([
      "sh",
      "-c",
      "stat -c %s /s/busybox; read go; /s/busybox --help 2>&1 | head -n 1",
    ]);
    const output = child.stdout.getReader();
    const first = await output.read();
    assert.equal(decode(first.value!).trim(), String(original.byteLength));
    await writeFile(file, v.bytes.b);
    await utimes(file, times.atime, new Date(times.mtimeMs + 5_000 + padding.length * 1000));
    const input = child.stdin.getWriter();
    await input.write(new TextEncoder().encode("\n"));
    await input.close();
    let rest = "";
    for (let chunk = await output.read(); !chunk.done; chunk = await output.read()) {
      rest += decode(chunk.value);
    }
    assert.equal((await child.status).code, 0);
    assert.equal(rest.slice(0, 10), v.b);
  }
  await guest.unmount("/s");
});

test("a reboot starts with an empty cache", async (t) => {
  const { guest, machine } = await boot(t, [ext4_root_mount()]);
  const v = await variants(guest);
  await sh(guest, "mkdir -p /d && cp /x/a /d/busybox && touch -r /x/ref /d/busybox && sync");
  assert.equal(await cache(guest, machine, "/d/busybox"), v.a);
  assert.ok(stats(machine).entries > 0);
  // Mount ids and change cookies count again from the start after a reboot.
  await guest.reboot();
  assert.equal(stats(machine).entries, 0);
  assert.equal(await which(guest, "/d/busybox"), v.a);
  await sh(guest, "cat /x/b > /d/busybox && touch -r /x/ref /d/busybox");
  assert.equal(await which(guest, "/d/busybox"), v.b);
});

test("the cache keeps to its bounds", async (t) => {
  const { guest, machine } = await boot(t, [ext4_root_mount()], {
    execCache: { maxEntries: 2 },
  });
  const v = await variants(guest);
  await sh(
    guest,
    "for d in 1 2 3; do mkdir -p /e$d && cp /x/a /e$d/busybox; done && cp /x/b /e3/busybox",
  );
  for (let round = 0; round < 3; round++) {
    assert.equal(await which(guest, "/e1/busybox"), v.a);
    assert.equal(await which(guest, "/e2/busybox"), v.a);
    assert.equal(await which(guest, "/e3/busybox"), v.b);
  }
  const bounded = stats(machine);
  assert.ok(bounded.entries <= 2);
  assert.ok(bounded.evictions > 0);

  const small = await boot(t, [ext4_root_mount()], {
    execCache: { maxBytes: v.bytes.a.byteLength + 1 },
  });
  await variants(small.guest);
  await sh(small.guest, "mkdir -p /e1 /e2 && cp /x/a /e1/busybox && cp /x/b /e2/busybox");
  for (let round = 0; round < 2; round++) {
    assert.equal(await which(small.guest, "/e1/busybox"), v.a);
    assert.equal(await which(small.guest, "/e2/busybox"), v.b);
  }
  assert.equal(await which(small.guest, "/e1/busybox"), v.a);
  assert.ok(stats(small.machine).evictions > 0);
  const by_bytes = stats(small.machine);
  assert.ok(by_bytes.bytes <= v.bytes.a.byteLength + 1);
  assert.equal(by_bytes.entries, 1);

  const off = await boot(t, [ext4_root_mount()], { execCache: false });
  await sh(off.guest, "true; true");
  assert.equal(stats(off.machine).entries, 0);
  assert.equal(stats(off.machine).hits, 0);
});

test("a hit applies the exec's own memory limit", async (t) => {
  const { guest, machine } = await boot(t, [ext4_root_mount()]);
  const v = await variants(guest);
  await sh(guest, "mkdir -p /d && cp /x/a /d/busybox");
  // Uncached and over the limit: exec fails.
  const limited = async () => {
    const { status, stderr } = await guest.run([
      "sh",
      "-c",
      "ulimit -v 1024; exec /d/busybox true",
    ]);
    return { code: status.code, stderr: decode(stderr) };
  };
  const uncached = await limited();
  assert.notEqual(uncached.code, 0);
  // Cache it, unlimited.
  assert.equal(await cache(guest, machine, "/d/busybox"), v.a);
  const hits = stats(machine).hits;
  const cached = await limited();
  assert.ok(stats(machine).hits > hits, "the limited exec looked up the cached image");
  assert.deepEqual(cached, uncached);
  // And the image still runs with no limit.
  assert.equal(await which(guest, "/d/busybox"), v.a);
});

test("concurrent execs of one file compile it once", async (t) => {
  const { guest, machine } = await boot(t, [ext4_root_mount()], { cpus: 4 });
  await variants(guest);
  await sh(guest, "mkdir -p /c && cp /x/a /c/busybox");
  const inserts = stats(machine).inserts;
  await sh(guest, "for i in 1 2 3 4 5 6; do /c/busybox true & done; wait");
  // Workers post inserts asynchronously; a hit proves the insert landed.
  const hits = stats(machine).hits;
  await sh(guest, "/c/busybox true");
  assert.ok(stats(machine).hits > hits);
  assert.equal(stats(machine).inserts, inserts + 1);
});

test("a hit clamps the image's memory to the exec's limit", async (t) => {
  const { guest, machine } = await boot(t, [ext4_root_mount()]);
  await variants(guest);
  await sh(guest, "mkdir -p /d && cp /x/a /d/busybox");
  // BusyBox needs 135 pages (8.4 MiB) and may grow to 4096 (256 MiB). With
  // a 32 MiB limit it starts, but cannot hold 24 MB in a shell variable as well.
  const grow = "x=$(yes a | head -c 24000001); echo ${#x}";
  const limited = ["sh", "-c", `ulimit -v 32768; exec /d/busybox sh -c '${grow}'`];
  const unlimited = ["sh", "-c", `exec /d/busybox sh -c '${grow}'`];
  const clamped = await thrice(guest, machine, limited);
  assert.notEqual(clamped.stdout, "24000001\n");
  const free = await thrice(guest, machine, unlimited);
  assert.equal(free.code, 0, free.stderr);
  assert.equal(free.stdout, "24000001\n");
  assert.deepEqual(await thrice(guest, machine, limited), clamped, "nor after an unlimited hit");
});

test("a hit checks the file's permissions and the mount's flags as an exec would", async (t) => {
  const { guest, machine } = await boot(t, [ext4_root_mount()]);
  const v = await variants(guest);
  await sh(
    guest,
    "echo user:x:1000:1000::/:/bin/sh >> /etc/passwd && echo user:x:1000: >> /etc/group && " +
      "mkdir -p /m && mount -t tmpfs m /m && chmod 755 /m && mkdir /m/s /m/x && " +
      "cp /x/a /m/busybox && cp /x/a /m/s/busybox && cp /x/a /m/x/busybox && " +
      "chmod 4755 /m/s/busybox && chmod 0111 /m/x/busybox",
  );

  // Setuid root, run by another user: the image starts with root's
  // effective id, whether it was compiled or cached. BusyBox drops it at
  // once, so read the ids exec recorded in the auxiliary vector, as root.
  const setuid = await thrice(guest, machine, [
    "sh",
    "-c",
    "setuidgid user /m/s/busybox sleep 5 & p=$!; " +
      'until [ "$(head -c 12 /proc/$p/cmdline)" = /m/s/busybox ]; do sleep 0.05; done; ' +
      "od -An -tu4 -v /proc/$p/auxv | tr -s ' ' '\\n' | " +
      "awk 'NF { a[n++] = $1 } END { for (i = 0; i < n; i += 2) if (a[i] == 11 || a[i] == 12) print a[i], a[i + 1] }'; " +
      "kill $p",
  ]);
  assert.equal(setuid.stdout, "11 1000\n12 0\n", "AT_UID is the user's, AT_EUID root's");

  // Executable but unreadable: another user may run it, cached or not.
  const exec_only = await thrice(guest, machine, ["setuidgid", "user", "/m/x/busybox", "id", "-u"]);
  assert.equal(exec_only.code, 0, exec_only.stderr);
  assert.equal(exec_only.stdout, "1000\n");

  // Cached, then no longer executable.
  assert.equal(await cache(guest, machine, "/m/busybox"), v.a);
  await sh(guest, "chmod a-x /m/busybox");
  const { status: denied } = await guest.run(["sh", "-c", "/m/busybox true"]);
  assert.equal(denied.code, 126, "permission denied");
  await sh(guest, "chmod 755 /m/busybox");
  assert.equal(await cache(guest, machine, "/m/busybox"), v.a);
  // Cached, then on a mount remounted noexec: the same mount, so the same key.
  await sh(guest, "mount -o remount,noexec /m");
  const { status: noexec } = await guest.run(["sh", "-c", "/m/busybox true"]);
  assert.equal(noexec.code, 126, "permission denied");
  await sh(guest, "umount /m");
});

test("a failed compile leaves no reservation behind", async (t) => {
  const { guest } = await boot(t, [ext4_root_mount()]);
  // Big enough for the cache to key it, and no valid image.
  const bad = new Uint8Array(512 * 1024).fill(0xff);
  bad.set([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  await guest.fs.mkdir("/d");
  await guest.fs.writeFile("/d/bad", bad, { mode: 0o755 });
  // The second run reserves the image. Were the reservation kept after its
  // compile failed, the third would wait 10 seconds for it.
  for (let run = 0; run < 3; run++) {
    const started = performance.now();
    const { status, stderr } = await guest.run(["env", "/d/bad"]);
    assert.equal(status.code, 126);
    assert.match(decode(stderr), /Exec format error/);
    assert.ok(performance.now() - started < 5_000, `run ${run + 1} waited on a compile`);
  }
});
