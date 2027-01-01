import assert from "node:assert/strict";
import {
  type FS,
  type FSAttributes,
  type FSCreateContext,
  type FSDirectoryEntry,
  FSError,
  type FSSetAttributes,
  fileSystemDevice,
} from "../machine/index.ts";
import { SeekMode } from "../guest/index.ts";
import { read_artifact } from "../../test/artifact.ts";
import { getdents_inode } from "../../test/disks.ts";
import { guest_test } from "../../test/guest.ts";
import { pattern_bytes } from "../../test/helpers.ts";

const FileType = {
  directory: 0o040000,
  file: 0o100000,
} as const;

class MemoryNode {
  readonly kind: "directory" | "file";
  mode: number;
  data = new Uint8Array();
  children = new Map<string, MemoryNode>();

  constructor(kind: "directory" | "file", mode: number) {
    this.kind = kind;
    this.mode = FileType[kind] | (mode & 0o7777);
  }
}

class MemoryHandle {
  readonly node: MemoryNode;

  constructor(node: MemoryNode) {
    this.node = node;
  }
}

class MemoryFileSystem implements FS<MemoryNode, MemoryHandle> {
  readonly root = new MemoryNode("directory", 0o755);
  handle_getattrs = 0;
  releases = 0;
  readdirs = 0;
  directory_releases = 0;
  destroys = 0;
  destroy_gate: Promise<void> | undefined;
  directory_open_waiter: (() => void) | undefined;
  readonly destroy_started = Promise.withResolvers<void>();

  #node(node: MemoryNode) {
    assert(node instanceof MemoryNode);
    return node;
  }

  #directory(node: MemoryNode) {
    const result = this.#node(node);
    if (result.kind !== "directory") throw new FSError("ENOTDIR");
    return result;
  }

  lookup(parent: MemoryNode, name: string) {
    return this.#directory(parent).children.get(name);
  }

  getattr(node: MemoryNode, handle?: MemoryHandle): FSAttributes {
    if (handle !== undefined) this.handle_getattrs += 1;
    const current = this.#node(node);
    return {
      mode: current.mode,
      size: BigInt(current.data.byteLength),
      nlink: current.kind === "directory" ? 2 : 1,
      uid: 0,
      gid: 0,
      blockSize: 4096,
    };
  }

  setattr(node: MemoryNode, changes: FSSetAttributes) {
    const current = this.#node(node);
    if (changes.mode !== undefined) {
      current.mode = (current.mode & 0o170000) | (changes.mode & 0o7777);
    }
    if (changes.size !== undefined) {
      if (current.kind !== "file") throw new FSError("EISDIR");
      const size = Number(changes.size);
      const data = new Uint8Array(size);
      data.set(current.data.subarray(0, size));
      current.data = data;
    }
    return this.getattr(current);
  }

  open(node: MemoryNode) {
    const current = this.#node(node);
    if (current.kind !== "file") throw new FSError("EISDIR");
    return new MemoryHandle(current);
  }

  create(parent: MemoryNode, name: string, _flags: number, context: FSCreateContext) {
    const directory = this.#directory(parent);
    if (directory.children.has(name)) throw new FSError("EEXIST");
    const node = new MemoryNode("file", context.mode);
    directory.children.set(name, node);
    return { node, handle: new MemoryHandle(node) };
  }

  read(node: MemoryNode, _handle: MemoryHandle, offset: bigint, length: number) {
    const current = this.#node(node);
    return current.data.slice(Number(offset), Number(offset) + length);
  }

  write(node: MemoryNode, _handle: MemoryHandle, offset: bigint, data: Uint8Array) {
    const current = this.#node(node);
    const start = Number(offset);
    if (start + data.byteLength > current.data.byteLength) {
      const grown = new Uint8Array(start + data.byteLength);
      grown.set(current.data);
      current.data = grown;
    }
    current.data.set(data, start);
    return data.byteLength;
  }

  opendir(node: MemoryNode) {
    this.directory_open_waiter?.();
    this.directory_open_waiter = undefined;
    return new MemoryHandle(this.#directory(node));
  }

  readdir(node: MemoryNode): FSDirectoryEntry<MemoryNode>[] {
    this.readdirs += 1;
    // Report files' modes but not directories', so that READDIR both takes
    // types from the listing and falls back to getattr.
    return [...this.#directory(node).children].map(([name, node]) => ({
      name,
      node,
      ...(node.kind === "file" ? { mode: node.mode } : {}),
    }));
  }

  release() {
    this.releases += 1;
  }

  // In-memory store: already durable in the host process, so flush and fsync
  // are declared no-ops.
  flush() {}

  fsync() {}

  releasedir() {
    this.directory_releases += 1;
  }

  async destroy() {
    this.destroys += 1;
    this.destroy_started.resolve();
    await this.destroy_gate;
  }

  mkdir(parent: MemoryNode, name: string, context: FSCreateContext) {
    const directory = this.#directory(parent);
    if (directory.children.has(name)) throw new FSError("EEXIST");
    const node = new MemoryNode("directory", context.mode);
    directory.children.set(name, node);
    return node;
  }

  unlink(parent: MemoryNode, name: string) {
    const directory = this.#directory(parent);
    const node = directory.children.get(name);
    if (!node) throw new FSError("ENOENT");
    if (node.kind !== "file") throw new FSError("EISDIR");
    directory.children.delete(name);
  }

  rmdir(parent: MemoryNode, name: string) {
    const directory = this.#directory(parent);
    const node = directory.children.get(name);
    if (!node) throw new FSError("ENOENT");
    if (node.kind !== "directory") throw new FSError("ENOTDIR");
    if (node.children.size !== 0) throw new FSError("ENOTEMPTY");
    directory.children.delete(name);
  }

  rename(old_parent: MemoryNode, old_name: string, new_parent: MemoryNode, new_name: string) {
    const old_directory = this.#directory(old_parent);
    const node = old_directory.children.get(old_name);
    if (!node) throw new FSError("ENOENT");
    old_directory.children.delete(old_name);
    this.#directory(new_parent).children.set(new_name, node);
  }
}

guest_test("virtio-fs", async (_t, fixture) => {
  const backend = new MemoryFileSystem();
  const device = fileSystemDevice(backend, { tag: "test", cache: false });
  const guest = await fixture.spawn([device]);
  const mounted = await guest.exec([
    "sh",
    "-c",
    "mkdir -p /tmp/shared && mount -t virtiofs test /tmp/shared",
  ]);
  const stderr = new Response(mounted.stderr).text();
  const status = await mounted.status;
  assert.equal(status.success, true, await stderr);

  const directory = "/tmp/shared/directory";
  await guest.fs.mkdir(directory);
  await guest.fs.writeTextFile(`${directory}/hello`, "hello from the guest");
  assert.equal(
    new TextDecoder().decode(backend.root.children.get("directory")!.children.get("hello")!.data),
    "hello from the guest",
  );
  assert.equal(await guest.fs.readTextFile(`${directory}/hello`), "hello from the guest");

  const open = await guest.fs.open(`${directory}/hello`);
  assert.equal((await open.stat()).size, 20);
  assert.equal(backend.handle_getattrs > 0, true);
  const first = new Uint8Array(5);
  assert.equal(await open.read(first), 5);
  assert.equal(new TextDecoder().decode(first), "hello");
  await open.seek(0, SeekMode.Start);
  backend.root.children.get("directory")!.children.get("hello")!.data = new TextEncoder().encode(
    "changed by the host",
  );
  const changed = new Uint8Array(7);
  assert.equal(await open.read(changed), 7);
  assert.equal(new TextDecoder().decode(changed), "changed");
  await open.close();
  backend.root.children.get("directory")!.children.get("hello")!.data = new TextEncoder().encode(
    "hello from the guest",
  );

  await guest.fs.chmod(`${directory}/hello`, 0o600);
  assert.equal((await guest.fs.stat(`${directory}/hello`)).mode & 0o777, 0o600);
  await guest.fs.truncate(`${directory}/hello`, 5);
  assert.equal(await guest.fs.readTextFile(`${directory}/hello`), "hello");

  const large = pattern_bytes(256 * 1024);
  await guest.fs.writeFile(`${directory}/large`, large);
  assert.deepEqual(await guest.fs.readFile(`${directory}/large`), large);

  // More entries than fit in one guest page exercises the no-MMU virtio-fs
  // readdir pagination path rather than only the first FUSE response.
  // Every third entry is a directory, so dirent types are checked on both
  // sides of every page boundary.
  const paged_directory = new MemoryNode("directory", 0o755);
  for (let index = 0; index < 192; index += 1) {
    paged_directory.children.set(
      `entry-${index.toString().padStart(3, "0")}`,
      new MemoryNode(index % 3 === 0 ? "directory" : "file", 0o755),
    );
  }
  backend.root.children.set("paged", paged_directory);
  const read_paged = async () => {
    const result = new Map<string, boolean>();
    const readdirs = backend.readdirs;
    for await (const entry of guest.fs.readDir("/tmp/shared/paged")) {
      assert.equal(entry.isFile, !entry.isDirectory, entry.name);
      assert.ok(!result.has(entry.name), `${entry.name} listed twice`);
      result.set(entry.name, entry.isDirectory);
    }
    // The handle keeps its first listing, so later READDIRs don't re-read it.
    assert.equal(backend.readdirs, readdirs + 1);
    return result;
  };
  const paged_entries = await read_paged();
  assert.equal(paged_entries.size, 192);
  for (const [name, is_directory] of paged_entries) {
    assert.equal(is_directory, paged_directory.children.get(name)!.kind === "directory", name);
  }
  // A new handle lists the directory afresh rather than reusing a listing.
  paged_directory.children.set("entry-192", new MemoryNode("file", 0o644));
  assert.equal((await read_paged()).size, 193);
  backend.root.children.delete("paged");

  await guest.fs.rename(`${directory}/hello`, `${directory}/renamed`);
  assert.deepEqual([...backend.root.children.get("directory")!.children.keys()].sort(), [
    "large",
    "renamed",
  ]);
  await guest.fs.remove(`${directory}/renamed`);
  await guest.fs.remove(`${directory}/large`);
  await guest.fs.remove(directory);
  assert.equal(backend.root.children.size, 0);

  await guest.fs.mkdir("/tmp/shared/source/child", { recursive: true });
  await guest.fs.mkdir("/tmp/shared/destination");
  const moved_directory_opened = Promise.withResolvers<void>();
  backend.directory_open_waiter = moved_directory_opened.resolve;
  const holding_moved_directory = await guest.exec([
    "sh",
    "-c",
    "exec 3< /tmp/shared/source/child; sleep 3600",
  ]);
  await moved_directory_opened.promise;
  await guest.fs.rename("/tmp/shared/source/child", "/tmp/shared/destination/child");
  await guest.fs.writeFile("/tmp/getdents-inode", await read_artifact(getdents_inode));
  await guest.fs.chmod("/tmp/getdents-inode", 0o755);
  const dotdot = await guest.exec([
    "/tmp/getdents-inode",
    "/tmp/shared/destination/child",
    "..",
    "/tmp/shared/destination",
  ]);
  const dotdot_stderr = new Response(dotdot.stderr).text();
  const dotdot_output = new Response(dotdot.stdout).text();
  const dotdot_status = await dotdot.status;
  assert.equal(dotdot_status.success, true, await dotdot_stderr);
  const [dotdot_inode, destination_inode] = (await dotdot_output).trim().split(" ").map(Number);
  assert.equal(dotdot_inode, destination_inode);

  await guest.fs.writeTextFile("/tmp/shared/held", "held open");
  const held = await guest.fs.open("/tmp/shared/held");
  const directory_opened = Promise.withResolvers<void>();
  backend.directory_open_waiter = directory_opened.resolve;
  const holding_directory = await guest.exec(["sh", "-c", "exec 3< /tmp/shared; sleep 3600"]);
  await directory_opened.promise;
  const releases = backend.releases;
  const directory_releases = backend.directory_releases;
  let finish_destroy!: () => void;
  backend.destroy_gate = new Promise((resolve) => {
    finish_destroy = resolve;
  });
  // The machine ends without waiting for the filesystem, which closes once.
  await guest.machine.close();
  assert.deepEqual(await guest.machine.exited, { reason: "kill" });
  let closed = false;
  void device.virtio.closed.then(() => {
    closed = true;
  });
  try {
    await backend.destroy_started.promise;
    assert.equal(closed, false);
    assert.equal(backend.releases, releases + 1);
    assert.equal(backend.directory_releases, directory_releases + 2);
    assert.equal(backend.destroys, 1);
  } finally {
    finish_destroy();
  }
  await device.virtio.closed;
  await guest.machine.close();
  assert.equal(backend.destroys, 1);
  void holding_moved_directory;
  void held;
  void holding_directory;
});
