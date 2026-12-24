import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { SystemError } from "../../src/machine/index.ts";
import { NodeFS } from "../../src/node/index.ts";

// Virtio-fs carries Linux ABI flags even when this test runs on another host.
const linux_open = {
  readonly: 0,
  writeonly: 1,
  readwrite: 2,
  create: 0x40,
  exclusive: 0x80,
  truncate: 0x200,
  closeOnExec: 0x80000,
  path: 0x200000,
} as const;

const temporary = await mkdtemp(path.join(tmpdir(), "linux-guest-virtio-fs-"));
const shared = path.join(temporary, "shared");
const outside = path.join(temporary, "outside");
await mkdir(shared);
await mkdir(outside);
after(() => rm(temporary, { recursive: true, force: true }));

test("node virtio-fs adapter reads and writes beneath its root", async () => {
  const filesystem = new NodeFS(shared);
  const created = await filesystem.create!(
    filesystem.root,
    "hello",
    linux_open.readwrite | linux_open.create | linux_open.exclusive,
    { mode: 0o100640, uid: process.getuid!(), gid: process.getgid!() },
  );
  assert.equal(
    await filesystem.write!(created.node, created.handle, 0n, new TextEncoder().encode("hello")),
    5,
  );
  assert.equal(
    new TextDecoder().decode(await filesystem.read!(created.node, created.handle, 0n, 5)),
    "hello",
  );
  await filesystem.release!(created.node, created.handle);
  assert.equal(await readFile(path.join(shared, "hello"), "utf8"), "hello");
  assert.equal((await filesystem.getattr(created.node)).mode & 0o777, 0o640);
});

test("node virtio-fs adapter rejects adversarial path components", async () => {
  const filesystem = new NodeFS(shared);
  for (const name of ["", ".", "..", "../outside", "/absolute", "nul\0byte"]) {
    await assert.rejects(
      async () => filesystem.lookup(filesystem.root, name),
      (error) => error instanceof SystemError && [13, 22].includes(error.errno),
      name,
    );
  }
});

test("node virtio-fs adapter exposes a final symlink without following it", async () => {
  await writeFile(path.join(outside, "secret"), "outside");
  await symlink(path.join(outside, "secret"), path.join(shared, "escape"));
  const filesystem = new NodeFS(shared);
  const escaped = await filesystem.lookup(filesystem.root, "escape");
  assert(escaped);
  assert.equal((await filesystem.getattr(escaped)).mode & constants.S_IFMT, constants.S_IFLNK);
  assert.equal(await filesystem.readlink!(escaped), path.join(outside, "secret"));
});

test("node virtio-fs adapter never follows a final symlink for metadata operations", async () => {
  const target = path.join(outside, "metadata-target");
  const link = path.join(shared, "metadata-escape");
  await writeFile(target, "outside", { mode: 0o640 });
  await symlink(target, link);
  const before = await stat(target);
  const filesystem = new NodeFS(shared);
  const escaped = await filesystem.lookup(filesystem.root, "metadata-escape");
  assert(escaped);

  await assert.rejects(
    filesystem.setattr!(escaped, { mode: 0o600 }),
    (error) => error instanceof SystemError && error.errno === 95,
  );
  await filesystem.setattr!(escaped, {
    atime: { seconds: 1n },
    mtime: { seconds: 1n },
  });
  await assert.rejects(
    filesystem.access!(escaped, constants.R_OK),
    (error) => error instanceof SystemError && error.errno === 40,
  );

  const after = await stat(target);
  assert.equal(after.mode, before.mode);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal((await lstat(link)).mtimeMs, 1000);
});

test("node virtio-fs adapter keeps open files distinct across unlink and recreate", async () => {
  const filesystem = new NodeFS(shared);
  const old = await filesystem.create!(filesystem.root, "recreated", linux_open.readwrite, {
    mode: constants.S_IFREG | 0o600,
    uid: process.getuid!(),
    gid: process.getgid!(),
  });
  await filesystem.write!(old.node, old.handle, 0n, new TextEncoder().encode("old"));
  await filesystem.unlink!(filesystem.root, "recreated");
  const replacement = await filesystem.create!(filesystem.root, "recreated", linux_open.readwrite, {
    mode: constants.S_IFREG | 0o600,
    uid: process.getuid!(),
    gid: process.getgid!(),
  });
  await filesystem.write!(
    replacement.node,
    replacement.handle,
    0n,
    new TextEncoder().encode("new"),
  );

  assert.equal((await filesystem.getattr(old.node, old.handle)).size, 3n);
  assert.equal(
    new TextDecoder().decode(await filesystem.read!(old.node, old.handle, 0n, 3)),
    "old",
  );
  await assert.rejects(
    filesystem.getattr(old.node),
    (error) => error instanceof SystemError && error.errno === 2,
  );
  await assert.rejects(
    filesystem.open!(old.node, linux_open.readonly),
    (error) => error instanceof SystemError && error.errno === 2,
  );
  await filesystem.setattr!(old.node, { size: 2n }, old.handle);
  assert.equal(new TextDecoder().decode(await filesystem.read!(old.node, old.handle, 0n, 3)), "ol");
  assert.equal(await readFile(path.join(shared, "recreated"), "utf8"), "new");
  await filesystem.release!(old.node, old.handle);
  await filesystem.release!(replacement.node, replacement.handle);
});

test("node virtio-fs adapter preserves inode generations across replacement rename", async () => {
  const filesystem = new NodeFS(shared);
  const source = await filesystem.create!(filesystem.root, "rename-source", linux_open.readwrite, {
    mode: constants.S_IFREG | 0o600,
    uid: process.getuid!(),
    gid: process.getgid!(),
  });
  const destination = await filesystem.create!(
    filesystem.root,
    "rename-destination",
    linux_open.readwrite,
    {
      mode: constants.S_IFREG | 0o600,
      uid: process.getuid!(),
      gid: process.getgid!(),
    },
  );
  await filesystem.write!(source.node, source.handle, 0n, new TextEncoder().encode("source"));
  await filesystem.release!(source.node, source.handle);
  await filesystem.release!(destination.node, destination.handle);

  await filesystem.rename!(filesystem.root, "rename-source", filesystem.root, "rename-destination");

  assert.equal(await filesystem.lookup(filesystem.root, "rename-destination"), source.node);
  assert.equal((await filesystem.getattr(source.node)).size, 6n);
  await assert.rejects(
    filesystem.getattr(destination.node),
    (error) => error instanceof SystemError && error.errno === 2,
  );
});

test("node virtio-fs adapter enforces read-only shares in the backend", async () => {
  const name = "read-only-source";
  await writeFile(path.join(shared, name), "readable");
  const filesystem = new NodeFS(shared, { readOnly: true });
  const node = await filesystem.lookup(filesystem.root, name);
  assert(node);
  const handle = await filesystem.open!(node, linux_open.readonly | linux_open.closeOnExec);
  assert.equal(new TextDecoder().decode(await filesystem.read!(node, handle, 0n, 8)), "readable");

  for (const operation of [
    () => filesystem.open!(node, linux_open.writeonly),
    () => filesystem.open!(node, linux_open.readonly | linux_open.truncate),
    () => filesystem.write!(node, handle, 0n, new Uint8Array([1])),
    () => filesystem.setattr!(node, { mode: 0o600 }),
    () =>
      filesystem.create!(filesystem.root, "read-only-created", linux_open.readwrite, {
        mode: constants.S_IFREG | 0o600,
        uid: process.getuid!(),
        gid: process.getgid!(),
      }),
    () =>
      filesystem.mkdir!(filesystem.root, "read-only-directory", {
        mode: constants.S_IFDIR | 0o700,
        uid: process.getuid!(),
        gid: process.getgid!(),
      }),
    () => filesystem.unlink!(filesystem.root, name),
  ]) {
    await assert.rejects(operation, (error) => error instanceof SystemError && error.errno === 30);
  }
  await filesystem.release!(node, handle);
  assert.equal(await readFile(path.join(shared, name), "utf8"), "readable");
});

test("node virtio-fs adapter rejects Linux open modes it cannot implement", async () => {
  const filesystem = new NodeFS(shared);
  const node = await filesystem.lookup(filesystem.root, "hello");
  assert(node);
  await assert.rejects(
    filesystem.open!(node, linux_open.readonly | linux_open.path),
    (error) => error instanceof SystemError && error.errno === 95,
  );
  await assert.rejects(filesystem.open!(node, 0x40000000), { code: "EINVAL" });
});

test("node virtio-fs adapter creates symbolic links", async () => {
  const filesystem = new NodeFS(shared);
  const linked = await filesystem.symlink!(filesystem.root, "hello-link", "hello", {
    mode: constants.S_IFLNK | 0o777,
    uid: process.getuid!(),
    gid: process.getgid!(),
  });
  assert.equal(await filesystem.readlink!(linked), "hello");
});

test("node virtio-fs adapter detects an ancestor replaced by a symlink", async () => {
  await mkdir(path.join(shared, "safe"));
  const filesystem = new NodeFS(shared);
  const safe = await filesystem.lookup(filesystem.root, "safe");
  assert(safe);

  await rename(path.join(shared, "safe"), path.join(shared, "moved"));
  await symlink(outside, path.join(shared, "safe"));
  await assert.rejects(
    async () => filesystem.lookup(safe, "secret"),
    (error) => error instanceof SystemError && error.errno === 13,
  );
});

test("node virtio-fs adapter moves known descendants with a renamed directory", async () => {
  const context = { mode: 0o40755, uid: process.getuid!(), gid: process.getgid!() };
  const filesystem = new NodeFS(shared);
  const tree = await filesystem.mkdir!(filesystem.root, "tree", context);
  const inner = await filesystem.mkdir!(tree, "inner", context);
  await writeFile(path.join(shared, "tree", "inner", "leaf"), "leaf");
  const leaf = await filesystem.lookup(inner, "leaf");
  assert(leaf);
  // A sibling whose name extends the renamed one's is not below it.
  const sibling = await filesystem.mkdir!(filesystem.root, "tree-sibling", context);

  await filesystem.rename!(filesystem.root, "tree", filesystem.root, "moved");

  assert.equal(await filesystem.lookup(filesystem.root, "moved"), tree);
  assert.equal(await filesystem.lookup(tree, "inner"), inner);
  assert.equal(await filesystem.lookup(inner, "leaf"), leaf);
  const opened = await filesystem.open!(leaf, linux_open.readonly);
  assert.equal(new TextDecoder().decode(await filesystem.read!(leaf, opened, 0n, 4)), "leaf");
  await filesystem.release!(leaf, opened);
  assert.equal(await filesystem.lookup(filesystem.root, "tree"), undefined);
  assert.equal(await filesystem.lookup(filesystem.root, "tree-sibling"), sibling);
  assert.equal((await filesystem.getattr(sibling)).mode & constants.S_IFMT, constants.S_IFDIR);
});

test("node virtio-fs adapter detaches the descendants of a replaced or removed name", async () => {
  const context = { mode: 0o40755, uid: process.getuid!(), gid: process.getgid!() };
  const filesystem = new NodeFS(shared);
  const source = await filesystem.mkdir!(filesystem.root, "replace-source", context);
  const target = await filesystem.mkdir!(filesystem.root, "replace-target", context);
  const kept = await filesystem.mkdir!(filesystem.root, "replace-target-kept", context);
  await mkdir(path.join(shared, "replace-target", "child"));
  const child = await filesystem.lookup(target, "child");
  assert(child);
  await rm(path.join(shared, "replace-target", "child"), { recursive: true });
  // The source has a child of the same name, which the old one must not become.
  await mkdir(path.join(shared, "replace-source", "child"));

  // Replacing the empty target detaches it and everything known below it.
  await filesystem.rename!(filesystem.root, "replace-source", filesystem.root, "replace-target");
  for (const node of [target, child]) {
    await assert.rejects(
      filesystem.getattr(node),
      (error) => error instanceof SystemError && error.errno === 2,
    );
  }
  assert.equal(await filesystem.lookup(filesystem.root, "replace-target"), source);
  const replacement = await filesystem.lookup(source, "child");
  assert(replacement);
  assert.notEqual(replacement, child);
  await filesystem.rmdir!(source, "child");
  assert.equal(await filesystem.lookup(filesystem.root, "replace-target-kept"), kept);

  await filesystem.rmdir!(filesystem.root, "replace-target");
  await assert.rejects(
    filesystem.getattr(source),
    (error) => error instanceof SystemError && error.errno === 2,
  );
  assert.equal((await filesystem.getattr(kept)).mode & constants.S_IFMT, constants.S_IFDIR);
});

test("node virtio-fs adapter never waits for the other end of a FIFO", async () => {
  execFileSync("mkfifo", [path.join(shared, "fifo")]);
  const filesystem = new NodeFS(shared);
  const node = await filesystem.lookup(filesystem.root, "fifo");
  assert(node);
  const handle = await filesystem.open(node, linux_open.readonly);
  await filesystem.release(node, handle);
  await assert.rejects(filesystem.open(node, linux_open.writeonly), SystemError);
});

// Holds a write lease on a file, as an NFS server does for a client that has it
// cached, and gives it up 100 ms after the kernel asks.
const LEASE = `
import fcntl, os, signal, sys, time
file = os.open(sys.argv[1], os.O_RDWR)
signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGIO])
fcntl.fcntl(file, fcntl.F_SETLEASE, fcntl.F_WRLCK)
print("held", flush=True)
signal.sigwait([signal.SIGIO])
time.sleep(0.1)
fcntl.fcntl(file, fcntl.F_SETLEASE, fcntl.F_UNLCK)
`;

test(
  "node virtio-fs adapter opens a file another program holds a lease on",
  { skip: process.platform !== "linux" },
  async (t) => {
    const filesystem = new NodeFS(shared);
    const file = path.join(shared, "leased");
    await writeFile(file, "contents");
    const node = await filesystem.lookup(filesystem.root, "leased");
    const leased = async (use: () => Promise<void>) => {
      const holder = spawn("python3", ["-c", LEASE, file], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      t.after(() => holder.kill());
      const exit = once(holder, "exit");
      await Promise.race([once(holder.stdout, "data"), exit]);
      await use();
      assert.deepEqual(await exit, [0, null]);
    };
    await leased(async () => {
      const handle = await filesystem.open!(node!, linux_open.readonly);
      const data = await filesystem.read!(node!, handle, 0n, 8);
      assert.equal(new TextDecoder().decode(data), "contents");
      await filesystem.release!(node!, handle);
    });
    await leased(async () => {
      assert.equal((await filesystem.setattr!(node!, { size: 3n })).size, 3n);
    });
    assert.equal(await readFile(file, "utf8"), "con");
  },
);

test("node virtio-fs adapter closes a file once its reads and writes are done", async () => {
  const filesystem = new NodeFS(shared);
  const context = { mode: 0o100600, uid: process.getuid!(), gid: process.getgid!() };
  const flags = linux_open.readwrite | linux_open.create;
  const { node, handle } = await filesystem.create(filesystem.root, "bulk", flags, context);
  const data = new Uint8Array(1024 * 1024).fill(7);
  const writing = filesystem.write(node, handle, 0n, data);
  const syncing = filesystem.fsync(node, handle, false);
  const releasing = filesystem.release(node, handle);
  // The descriptor's number belongs to nobody, or to another file, from here.
  await assert.rejects(filesystem.write(node, handle, 0n, data), { code: "EBADF" });
  await assert.rejects(filesystem.release(node, handle), { code: "EBADF" });
  assert.equal(await writing, data.length);
  await Promise.all([syncing, releasing]);

  const opened = await filesystem.open(node, linux_open.readonly);
  assert.deepEqual(await filesystem.read(node, opened, 0n, data.length + 10), data);
  assert.deepEqual(await filesystem.read(node, opened, 1024n * 1024n - 3n, 4096), data.slice(0, 3));
  await filesystem.release(node, opened);
});

test("node virtio-fs adapter needs a directory that exists", () => {
  assert.throws(() => new NodeFS(path.join(shared, "nowhere")), { code: "ENOENT" });
});
