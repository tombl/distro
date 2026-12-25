// SPDX-License-Identifier: MIT

import type {
  FS,
  FSAttributes,
  FSCreateContext,
  FSDirectoryEntry,
  FSSetAttributes,
  FSStat,
} from "../devices/index.ts";
import { type ErrnoCode, SystemError } from "../internal/error.ts";
import {
  accessSync,
  type BigIntStats,
  chmodSync,
  closeSync,
  constants,
  type Dirent,
  fchmodSync,
  fchownSync,
  fdatasync,
  fstatSync,
  fsync,
  ftruncateSync,
  futimesSync,
  lchownSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  openSync,
  read,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statfsSync,
  symlinkSync,
  unlinkSync,
  write,
  writeSync,
} from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";

const read_async = promisify(read);
const write_async = promisify(write);
const fsync_async = promisify(fsync);
const fdatasync_async = promisify(fdatasync);

// Reads and writes up to this size are made synchronously. See NodeFS.
const SYNC_IO = 64 * 1024;

const known_errors = new Set([
  "EACCES",
  "EBADF",
  "EEXIST",
  "EINVAL",
  "EIO",
  "EISDIR",
  "ELOOP",
  "ENAMETOOLONG",
  "ENOENT",
  "ENOSPC",
  "ENOSYS",
  "ENOTDIR",
  "ENOTEMPTY",
  "EOPNOTSUPP",
  "EPERM",
  "EROFS",
]);

function filesystem_error(error: unknown): never {
  if (error instanceof SystemError) throw error;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code && known_errors.has(code)) {
    throw new SystemError(code as ErrnoCode, (error as Error).message);
  }
  throw new SystemError("EIO", error instanceof Error ? error.message : String(error));
}

function node_call<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    filesystem_error(error);
  }
}

function valid_name(name: string) {
  if (
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\0") ||
    name.includes(path.sep)
  ) {
    throw new SystemError("EINVAL", "invalid path component");
  }
  return name;
}

function seconds(nanoseconds: bigint) {
  return {
    seconds: nanoseconds / 1_000_000_000n,
    nanoseconds: Number(nanoseconds % 1_000_000_000n),
  };
}

function attributes(stats: BigIntStats): FSAttributes {
  return {
    mode: Number(stats.mode),
    size: stats.size,
    blocks: stats.blocks,
    nlink: Number(stats.nlink),
    uid: Number(stats.uid),
    gid: Number(stats.gid),
    rdev: Number(stats.rdev),
    blockSize: Number(stats.blksize),
    atime: seconds(stats.atimeNs),
    mtime: seconds(stats.mtimeNs),
    ctime: seconds(stats.ctimeNs),
  };
}

function checked_offset(value: bigint) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0) {
    throw new SystemError("EINVAL", "offset exceeds JavaScript's integer range");
  }
  return result;
}

// The guest uses asm-generic Linux open flags. Translate them rather than
// relying on their values happening to match the host's node:fs constants.
const linux_open = {
  access: 0x3,
  readonly: 0,
  writeonly: 0x1,
  readwrite: 0x2,
  exec: 0x20,
  create: 0x40,
  exclusive: 0x80,
  noTerminal: 0x100,
  truncate: 0x200,
  append: 0x400,
  nonblocking: 0x800,
  dataSync: 0x1000,
  direct: 0x4000,
  largeFile: 0x8000,
  directory: 0x10000,
  noFollow: 0x20000,
  noAtime: 0x40000,
  closeOnExec: 0x80000,
  sync: 0x100000,
  path: 0x200000,
  temporaryFile: 0x400000,
} as const;

const host_constants = constants as unknown as Record<string, number | undefined>;

function translate_open_flags(flags: number) {
  if (!Number.isInteger(flags) || flags < 0 || flags > 0xffff_ffff) {
    throw new SystemError("EINVAL", "invalid Linux open flags");
  }

  let remaining = flags;
  const access = remaining & linux_open.access;
  remaining &= ~linux_open.access;
  let result: number;
  if (access === linux_open.readonly) result = constants.O_RDONLY;
  else if (access === linux_open.writeonly) result = constants.O_WRONLY;
  else if (access === linux_open.readwrite) result = constants.O_RDWR;
  else throw new SystemError("EINVAL", "invalid Linux open access mode");

  const map = (linux: number, host: number | undefined, name: string) => {
    if (!(remaining & linux)) return;
    remaining &= ~linux;
    if (host === undefined) {
      throw new SystemError("EOPNOTSUPP", `${name} is not supported by this host`);
    }
    result |= host;
  };

  map(linux_open.create, constants.O_CREAT, "O_CREAT");
  map(linux_open.exclusive, constants.O_EXCL, "O_EXCL");
  map(linux_open.noTerminal, constants.O_NOCTTY, "O_NOCTTY");
  map(linux_open.truncate, constants.O_TRUNC, "O_TRUNC");
  map(linux_open.append, constants.O_APPEND, "O_APPEND");
  map(linux_open.nonblocking, constants.O_NONBLOCK, "O_NONBLOCK");
  if (remaining & linux_open.sync) {
    remaining &= ~(linux_open.sync | linux_open.dataSync);
    result |= constants.O_SYNC;
  } else {
    map(linux_open.dataSync, host_constants.O_DSYNC, "O_DSYNC");
  }
  map(linux_open.direct, host_constants.O_DIRECT, "O_DIRECT");
  map(linux_open.directory, constants.O_DIRECTORY, "O_DIRECTORY");
  map(linux_open.noFollow, constants.O_NOFOLLOW, "O_NOFOLLOW");
  map(linux_open.noAtime, host_constants.O_NOATIME, "O_NOATIME");

  // Linux marks execve's read with __FMODE_EXEC. The guest checks execute
  // permission and runs the program. The host only reads its bytes.
  // O_LARGEFILE and O_CLOEXEC also describe the guest's descriptor.
  remaining &= ~(linux_open.exec | linux_open.largeFile | linux_open.closeOnExec);

  if (remaining & (linux_open.path | linux_open.temporaryFile)) {
    throw new SystemError("EOPNOTSUPP", "unsupported Linux open mode");
  }
  if (remaining !== 0) {
    throw new SystemError("EINVAL", `unsupported Linux open flags 0x${remaining.toString(16)}`);
  }
  return result;
}

// Opening a FIFO waits for its other end, which would stop the event loop.
// The guest never opens one here, but a compromised guest could ask to.
const never_wait = constants.O_NONBLOCK ?? 0;

/**
 * Opens a file with `never_wait`. If another program holds a lease on it, as
 * an NFS server does for a client that has it cached, the open fails
 * with EAGAIN and asks for the lease back. Linux takes it after 45 seconds at
 * most, by default. `open` runs again each time, so it must check its path.
 */
async function open_leased(open: () => number): Promise<number> {
  for (let delay = 1; ; delay = Math.min(delay * 2, 50)) {
    try {
      return open();
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EAGAIN") filesystem_error(error);
    }
    await setTimeout(delay);
  }
}

function is_durable(flags: number) {
  return (flags & (linux_open.sync | linux_open.dataSync | linux_open.direct)) !== 0;
}

function may_write(flags: number) {
  const access = flags & linux_open.access;
  return (
    access === linux_open.writeonly ||
    access === linux_open.readwrite ||
    (flags &
      (linux_open.create | linux_open.truncate | linux_open.append | linux_open.temporaryFile)) !==
      0
  );
}

/** A directory entry's file type, as mode bits (S_IFMT), from readdir's own types. */
function dirent_mode(entry: Dirent): number | undefined {
  if (entry.isFile()) return 0o100000;
  if (entry.isDirectory()) return 0o040000;
  if (entry.isSymbolicLink()) return 0o120000;
  if (entry.isFIFO()) return 0o010000;
  if (entry.isSocket()) return 0o140000;
  if (entry.isCharacterDevice()) return 0o020000;
  if (entry.isBlockDevice()) return 0o060000;
  return undefined;
}

class Node {
  parts: string[];
  attached = true;
  /** Known nodes directly below this one, so removal and rename visit only them. */
  readonly children = new Map<string, Node>();

  constructor(parts: string[]) {
    this.parts = parts;
  }
}

class Handle {
  /** The open file, or undefined for a directory or once released. */
  fd: number | undefined;
  /** Whether each write waits for the disk. */
  readonly durable: boolean;
  /** Settles once no asynchronous call uses the descriptor. */
  idle: Promise<unknown> | undefined;

  constructor(fd?: number, durable = false) {
    this.fd = fd;
    this.durable = durable;
  }

  /** Runs an asynchronous call that `release` waits for before closing. */
  async use<T>(operation: Promise<T>): Promise<T> {
    this.idle = Promise.allSettled([this.idle, operation]);
    try {
      return await operation;
    } catch (error) {
      filesystem_error(error);
    }
  }
}

function open_file(handle: Handle) {
  if (!(handle instanceof Handle) || handle.fd === undefined) throw new SystemError("EBADF");
  return handle.fd;
}

export interface NodeFSOptions {
  /** Reject all operations which could modify the shared directory. */
  readOnly?: boolean;
}

/**
 * A virtio-fs backend rooted at a host `node:fs` directory.
 *
 * Symbolic links are returned without following their final targets. The guest
 * kernel resolves them inside the guest namespace. Path and symlink escapes are
 * rejected when the host directory is stable.
 *
 * Use an application-owned directory. This is not a sandbox against another
 * host process concurrently restructuring the shared tree: standard Node APIs
 * cannot resolve every operation beneath a trusted directory descriptor.
 *
 * Operations on names and metadata, and small reads and writes, block the
 * event loop. Each takes a few microseconds on a local file system, which is
 * less of the event loop's time than starting the same call asynchronously
 * and collecting its result, and the guest waits for a fraction as long.
 * Large reads and writes, and syncs, are asynchronous.
 */
export class NodeFS implements FS<Node, Handle> {
  readonly root: Node;
  readonly readOnly: boolean;
  readonly #root_path: string;
  /** What the path of everything below the root starts with. */
  readonly #prefix: string;
  readonly #nodes = new Map<string, Node>();

  constructor(root: string, options: NodeFSOptions = {}) {
    this.root = new Node([]);
    this.readOnly = options.readOnly ?? false;
    this.#nodes.set("", this.root);
    this.#root_path = node_call(() => realpathSync.native(path.resolve(root)));
    this.#prefix = this.#root_path.endsWith(path.sep)
      ? this.#root_path
      : this.#root_path + path.sep;
  }

  #writable() {
    if (this.readOnly) throw new SystemError("EROFS", "filesystem is read-only");
  }

  #node(parts: string[]): Node {
    const key = parts.join("/");
    let node = this.#nodes.get(key);
    if (!node) {
      node = new Node(parts);
      this.#nodes.set(key, node);
      // Register with the parent so #forget and rename can walk the subtree
      // instead of scanning every node.
      this.#node(parts.slice(0, -1)).children.set(parts[parts.length - 1]!, node);
    }
    return node;
  }

  #parts(node: Node) {
    if (!(node instanceof Node)) {
      throw new SystemError("EINVAL", "node belongs to another filesystem");
    }
    if (!node.attached) {
      throw new SystemError("ENOENT", "filesystem node is no longer attached");
    }
    return node.parts;
  }

  // Validation and the pathname call after it must stay in one synchronous
  // turn. Nothing in this process, such as another machine sharing the
  // directory, can then replace an ancestor with a link in between. Host
  // namespace changes remain the documented limitation above.
  #validated_path(parts: readonly string[]) {
    // This proves containment only for the namespace observed now. The later
    // Node pathname syscall resolves ancestors again, so this cannot be a
    // security boundary against concurrent host mutation. Closing that race
    // requires descriptor-relative/openat2 operations Node does not expose.
    if (parts.length === 0) return this.#root_path;
    // Every part is a single name, so joining them cannot leave the root.
    const parent = this.#prefix + parts.slice(0, -1).join(path.sep);
    const actual_parent = node_call(() => realpathSync.native(parent));
    if (actual_parent !== this.#root_path && !actual_parent.startsWith(this.#prefix)) {
      throw new SystemError("EACCES", "path escapes through a symbolic link");
    }
    return this.#prefix + parts.join(path.sep);
  }

  #stats(node: Node) {
    const target = this.#validated_path(this.#parts(node));
    return node_call(() => lstatSync(target, { bigint: true }));
  }

  #forget(parts: readonly string[]) {
    const node = this.#nodes.get(parts.join("/"));
    if (!node || node === this.root) return;
    this.#nodes.get(parts.slice(0, -1).join("/"))?.children.delete(parts[parts.length - 1]!);
    const detach = (n: Node) => {
      this.#nodes.delete(n.parts.join("/"));
      n.attached = false;
      for (const child of n.children.values()) detach(child);
      n.children.clear();
    };
    detach(node);
  }

  async lookup(parent: Node, name: string) {
    const parts = [...this.#parts(parent), valid_name(name)];
    try {
      const target = this.#validated_path(parts);
      if (node_call(() => lstatSync(target, { throwIfNoEntry: false }))) return this.#node(parts);
    } catch (error) {
      if (!(error instanceof SystemError) || error.code !== "ENOENT") throw error;
    }
    this.#forget(parts);
    return undefined;
  }

  async getattr(node: Node, handle?: Handle) {
    if (handle instanceof Handle && handle.fd !== undefined) {
      const { fd } = handle;
      return attributes(node_call(() => fstatSync(fd, { bigint: true })));
    }
    return attributes(this.#stats(node));
  }

  async readlink(node: Node) {
    const target = this.#validated_path(this.#parts(node));
    return node_call(() => readlinkSync(target));
  }

  async symlink(parent: Node, name: string, target: string, _context: FSCreateContext) {
    this.#writable();
    const parts = [...this.#parts(parent), valid_name(name)];
    const link = this.#validated_path(parts);
    node_call(() => symlinkSync(target, link));
    return this.#node(parts);
  }

  async setattr(node: Node, changes: FSSetAttributes, handle?: Handle) {
    this.#writable();
    const fd = handle instanceof Handle ? handle.fd : undefined;
    if (fd === undefined && changes.size !== undefined) {
      const size = checked_offset(changes.size);
      const temporary = await open_leased(() =>
        openSync(
          this.#validated_path(this.#parts(node)),
          constants.O_WRONLY | constants.O_NOFOLLOW | never_wait,
        ),
      );
      try {
        node_call(() => ftruncateSync(temporary, size));
      } finally {
        closeSync(temporary);
      }
    }
    const target = fd === undefined ? this.#validated_path(this.#parts(node)) : "";
    const current = () =>
      fd === undefined ? lstatSync(target, { bigint: true }) : fstatSync(fd, { bigint: true });
    return node_call(() => {
      if (changes.mode !== undefined) {
        const mode = changes.mode & 0o7777;
        if (fd !== undefined) fchmodSync(fd, mode);
        else {
          if (current().isSymbolicLink()) {
            throw new SystemError("EOPNOTSUPP", "cannot change a symbolic link's mode");
          }
          chmodSync(target, mode);
        }
      }
      if (changes.uid !== undefined || changes.gid !== undefined) {
        const existing = current();
        const uid = changes.uid ?? Number(existing.uid);
        const gid = changes.gid ?? Number(existing.gid);
        if (fd !== undefined) fchownSync(fd, uid, gid);
        else lchownSync(target, uid, gid);
      }
      if (fd !== undefined && changes.size !== undefined)
        ftruncateSync(fd, checked_offset(changes.size));
      if (changes.atime !== undefined || changes.mtime !== undefined) {
        const existing = current();
        const now = new Date();
        const to_date = (value: FSSetAttributes["atime"], fallback: bigint) => {
          if (value === undefined) return new Date(Number(fallback / 1_000_000n));
          if (value === "now") return now;
          return new Date(Number(value.seconds * 1000n) + (value.nanoseconds ?? 0) / 1_000_000);
        };
        const atime = to_date(changes.atime, existing.atimeNs);
        const mtime = to_date(changes.mtime, existing.mtimeNs);
        if (fd !== undefined) futimesSync(fd, atime, mtime);
        else lutimesSync(target, atime, mtime);
      }
      return attributes(current());
    });
  }

  async open(node: Node, flags: number) {
    if (this.readOnly && may_write(flags)) this.#writable();
    const host_flags = translate_open_flags(flags) | constants.O_NOFOLLOW | never_wait;
    const fd = await open_leased(() =>
      openSync(this.#validated_path(this.#parts(node)), host_flags),
    );
    return new Handle(fd, is_durable(flags));
  }

  async create(parent: Node, name: string, flags: number, context: FSCreateContext) {
    this.#writable();
    const host_flags =
      translate_open_flags(flags | linux_open.create) | constants.O_NOFOLLOW | never_wait;
    const parts = [...this.#parts(parent), valid_name(name)];
    const fd = await open_leased(() =>
      openSync(this.#validated_path(parts), host_flags, context.mode & 0o7777),
    );
    return { node: this.#node(parts), handle: new Handle(fd, is_durable(flags)) };
  }

  async read(_node: Node, handle: Handle, offset: bigint, length: number) {
    const fd = open_file(handle);
    const position = checked_offset(offset);
    // Not zeroed: only the bytes read are returned.
    const buffer = Buffer.allocUnsafeSlow(length);
    const size =
      length <= SYNC_IO
        ? node_call(() => readSync(fd, buffer, 0, length, position))
        : (await handle.use(read_async(fd, buffer, 0, length, position))).bytesRead;
    return new Uint8Array(buffer.buffer, 0, size);
  }

  async write(_node: Node, handle: Handle, offset: bigint, data: Uint8Array) {
    this.#writable();
    const fd = open_file(handle);
    const position = checked_offset(offset);
    if (data.byteLength <= SYNC_IO && !handle.durable) {
      return node_call(() => writeSync(fd, data, 0, data.byteLength, position));
    }
    const written = handle.use(write_async(fd, data, 0, data.byteLength, position));
    return (await written).bytesWritten;
  }

  // FLUSH comes with every close() of a descriptor (each dup's too), which
  // doesn't make data durable on Linux either: fsync() does (FSYNC, below).
  // virtiofsd's flush syncs nothing as well. ENOSYS tells the guest so, and
  // its later closes succeed without asking.
  async flush(_node: Node, handle: Handle) {
    open_file(handle);
    throw new SystemError("ENOSYS");
  }

  async fsync(_node: Node, handle: Handle, dataOnly: boolean) {
    const fd = open_file(handle);
    await handle.use(dataOnly ? fdatasync_async(fd) : fsync_async(fd));
  }

  async release(_node: Node, handle: Handle) {
    const fd = open_file(handle);
    // The host can reuse the descriptor's number as soon as it is closed.
    handle.fd = undefined;
    if (handle.idle) await handle.idle;
    node_call(() => closeSync(fd));
  }

  async opendir(node: Node) {
    if (!this.#stats(node).isDirectory()) throw new SystemError("ENOTDIR");
    return new Handle();
  }

  async readdir(node: Node, _handle: Handle): Promise<FSDirectoryEntry<Node>[]> {
    const parts = this.#parts(node);
    const target = this.#validated_path(parts);
    return node_call(() => readdirSync(target, { withFileTypes: true })).map((entry) => ({
      name: entry.name,
      node: this.#node([...parts, entry.name]),
      mode: dirent_mode(entry),
    }));
  }

  async mkdir(parent: Node, name: string, context: FSCreateContext) {
    this.#writable();
    const parts = [...this.#parts(parent), valid_name(name)];
    const target = this.#validated_path(parts);
    node_call(() => mkdirSync(target, { mode: context.mode & 0o7777 }));
    return this.#node(parts);
  }

  async unlink(parent: Node, name: string) {
    this.#writable();
    const parts = [...this.#parts(parent), valid_name(name)];
    const target = this.#validated_path(parts);
    node_call(() => unlinkSync(target));
    this.#forget(parts);
  }

  async rmdir(parent: Node, name: string) {
    this.#writable();
    const parts = [...this.#parts(parent), valid_name(name)];
    const target = this.#validated_path(parts);
    node_call(() => rmdirSync(target));
    this.#forget(parts);
  }

  async rename(oldParent: Node, oldName: string, newParent: Node, newName: string) {
    this.#writable();
    const old_parts = [...this.#parts(oldParent), valid_name(oldName)];
    const new_parts = [...this.#parts(newParent), valid_name(newName)];
    if (old_parts.join("/") === new_parts.join("/")) return;
    const source = this.#validated_path(old_parts);
    const destination = this.#validated_path(new_parts);
    node_call(() => renameSync(source, destination));

    this.#forget(new_parts);
    const moved = this.#nodes.get(old_parts.join("/"));
    if (moved) {
      this.#nodes
        .get(old_parts.slice(0, -1).join("/"))
        ?.children.delete(old_parts[old_parts.length - 1]!);
      const move = (n: Node, parts: string[]) => {
        this.#nodes.delete(n.parts.join("/"));
        n.parts = parts;
        this.#nodes.set(parts.join("/"), n);
        for (const [name, child] of n.children) move(child, [...parts, name]);
      };
      move(moved, new_parts);
      this.#node(new_parts.slice(0, -1)).children.set(new_parts[new_parts.length - 1]!, moved);
    }
  }

  async access(node: Node, mask: number) {
    if (this.#stats(node).isSymbolicLink()) throw new SystemError("ELOOP");
    const target = this.#validated_path(this.#parts(node));
    node_call(() => accessSync(target, mask));
  }

  async statfs(_node: Node): Promise<FSStat> {
    const stats = node_call(() => statfsSync(this.#root_path, { bigint: true }));
    return {
      blocks: stats.blocks,
      blocksFree: stats.bfree,
      blocksAvailable: stats.bavail,
      files: stats.files,
      filesFree: stats.ffree,
      blockSize: Number(stats.bsize),
      fragmentSize: Number(stats.bsize),
      nameLength: 255,
    };
  }
}
