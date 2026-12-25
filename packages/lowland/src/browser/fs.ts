// SPDX-License-Identifier: MIT

import {
  checked_number,
  type FS,
  type FSAttributes,
  type FSCreateContext,
  type FSDirectoryEntry,
  FSError,
  type FSSetAttributes,
  type FSTimestamp,
  validate_name,
} from "../devices/fs.ts";

const FileType = {
  directory: 0o040000,
  file: 0o100000,
} as const;

const OpenFlags = {
  EXCLUSIVE: 0x80,
  TRUNCATE: 0x200,
} as const;

interface Metadata {
  mode: number;
  uid: number;
  gid: number;
  atime: FSTimestamp;
  mtime: FSTimestamp;
  mtime_override: boolean;
  ctime: FSTimestamp;
}

function now(): FSTimestamp {
  const milliseconds = Date.now();
  return {
    seconds: BigInt(Math.floor(milliseconds / 1000)),
    nanoseconds: (milliseconds % 1000) * 1_000_000,
  };
}

function opfs_error(error: unknown): never {
  if (error instanceof FSError) throw error;
  const name = error instanceof DOMException ? error.name : "";
  const code =
    {
      InvalidModificationError: "ENOTEMPTY",
      NoModificationAllowedError: "EACCES",
      NotAllowedError: "EACCES",
      NotFoundError: "ENOENT",
      QuotaExceededError: "ENOSPC",
      TypeMismatchError: "EINVAL",
    }[name] ?? "EIO";
  throw new FSError(
    code as ConstructorParameters<typeof FSError>[0],
    error instanceof Error ? error.message : String(error),
  );
}

async function opfs_call<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    opfs_error(error);
  }
}

class Node {
  parts: string[];
  handle: FileSystemHandle;
  metadata: Metadata;
  mutation = Promise.resolve();
  // Browser handles identify a locator rather than an inode generation and may
  // resolve a same-path recreation. Once removal is observed, permanently
  // detach this generation so old guest handles fail instead of retargeting it.
  attached = true;

  constructor(parts: string[], handle: FileSystemHandle, metadata: Metadata) {
    this.parts = parts;
    this.handle = handle;
    this.metadata = metadata;
  }
}

function default_metadata(kind: FileSystemHandle["kind"]): Metadata {
  const timestamp = now();
  return {
    mode: FileType[kind] | (kind === "directory" ? 0o755 : 0o644),
    uid: 0,
    gid: 0,
    atime: timestamp,
    mtime: timestamp,
    mtime_override: false,
    ctime: timestamp,
  };
}

/**
 * A virtio-fs backend for a browser `FileSystemDirectoryHandle`.
 *
 * The browser File System API exposes no Unix ownership, permissions, links,
 * or inode metadata. This adapter presents conventional synthetic values for
 * them and keeps chmod/chown/timestamp changes for the lifetime of this object.
 *
 * Rename copies to the destination and then removes the source because the
 * portable API has no atomic namespace rename. A replaced file keeps its old
 * contents until the new ones are complete. Failing to remove the source leaves
 * both names. If the page closes during a rename, a partial copy can remain
 * beside the source. Two spellings of one name, on a disk that ignores case,
 * cannot be renamed to each other.
 *
 * Browser handles cannot keep an unlinked file alive like a POSIX descriptor.
 * When this adapter observes removal, existing descriptors become stale and
 * fail rather than targeting a new entry created at the same path. An external
 * remove-and-recreate with no observed missing state cannot be distinguished.
 * Writes and truncations through one adapter are serialized per node and wait
 * for a rename of their file to finish, and its namespace operations are
 * serialized across the whole adapter, but other adapters or applications can
 * still race its portable API operations.
 */
export class BrowserFS implements FS<Node, Node> {
  readonly root: Node;
  readonly #nodes = new Map<string, Node>();
  // Namespace operations await the browser between observing a path and
  // recording the result in #nodes, so overlapping ones could apply a stale
  // observation over a newer one: a lookup that saw no entry would detach a
  // node another call had just created there. Running them one at a time
  // keeps #nodes consistent with this adapter's own changes. The virtio-fs
  // device already issues requests one at a time, so this costs it nothing.
  #namespace = Promise.resolve();

  constructor(root: FileSystemDirectoryHandle) {
    this.root = new Node([], root, default_metadata("directory"));
    this.#nodes.set("", this.root);
  }

  #as_node(node: Node) {
    if (!node.attached) {
      throw new FSError("ENOENT", "filesystem node is no longer attached");
    }
    return node;
  }

  #directory(node: Node) {
    const result = this.#as_node(node);
    if (result.handle.kind !== "directory") {
      throw new FSError("ENOTDIR");
    }
    return result.handle as FileSystemDirectoryHandle;
  }

  #remember(parts: string[], handle: FileSystemHandle) {
    const key = parts.join("/");
    let node = this.#nodes.get(key);
    if (!node) {
      node = new Node(parts, handle, default_metadata(handle.kind));
      this.#nodes.set(key, node);
    } else {
      node.handle = handle;
    }
    return node;
  }

  #forget(parts: readonly string[]) {
    const key = parts.join("/");
    for (const [candidate, node] of this.#nodes) {
      if (candidate === key || candidate.startsWith(`${key}/`)) {
        node.attached = false;
        this.#nodes.delete(candidate);
      }
    }
  }

  async #acquire(node: Node) {
    const previous = node.mutation;
    const completion = Promise.withResolvers<void>();
    node.mutation = completion.promise;
    await previous;
    return completion.resolve;
  }

  async #mutate<T>(node: Node, operation: () => Promise<T>): Promise<T> {
    const release = await this.#acquire(node);
    try {
      return await operation();
    } finally {
      release();
    }
  }

  async #exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.#namespace;
    const completion = Promise.withResolvers<void>();
    this.#namespace = completion.promise;
    await previous;
    try {
      return await operation();
    } finally {
      completion.resolve();
    }
  }

  async #child(
    parent: FileSystemDirectoryHandle,
    name: string,
  ): Promise<FileSystemHandle | undefined> {
    try {
      return await parent.getDirectoryHandle(name);
    } catch (error) {
      if (
        !(error instanceof DOMException) ||
        !["NotFoundError", "TypeMismatchError"].includes(error.name)
      ) {
        opfs_error(error);
      }
    }
    try {
      return await parent.getFileHandle(name);
    } catch (error) {
      if (
        error instanceof DOMException &&
        ["NotFoundError", "TypeMismatchError"].includes(error.name)
      ) {
        return undefined;
      }
      opfs_error(error);
    }
  }

  lookup(parent: Node, name: string) {
    return this.#exclusive(() => this.#lookup(parent, name));
  }

  async #lookup(parent: Node, name: string) {
    const parent_node = this.#as_node(parent);
    const parts = [...parent_node.parts, validate_name(name)];
    const handle = await this.#child(this.#directory(parent), name);
    if (!handle) {
      this.#forget(parts);
      return undefined;
    }
    return this.#remember(parts, handle);
  }

  async getattr(node: Node): Promise<FSAttributes> {
    const current = this.#as_node(node);
    let size = 0n;
    if (current.handle.kind === "file") {
      const file = await opfs_call((current.handle as FileSystemFileHandle).getFile());
      size = BigInt(file.size);
      if (!current.metadata.mtime_override) {
        current.metadata.mtime = {
          seconds: BigInt(Math.floor(file.lastModified / 1000)),
          nanoseconds: (file.lastModified % 1000) * 1_000_000,
        };
      }
    }
    return {
      mode: current.metadata.mode,
      size,
      nlink: current.handle.kind === "directory" ? 2 : 1,
      uid: current.metadata.uid,
      gid: current.metadata.gid,
      blockSize: 4096,
      atime: current.metadata.atime,
      mtime: current.metadata.mtime,
      ctime: current.metadata.ctime,
    };
  }

  async setattr(node: Node, changes: FSSetAttributes) {
    const current = this.#as_node(node);
    return await this.#mutate(current, async () => {
      this.#as_node(current);
      if (changes.size !== undefined) {
        if (current.handle.kind !== "file") {
          throw new FSError("EISDIR");
        }
        const writable = await opfs_call(
          (current.handle as FileSystemFileHandle).createWritable({
            keepExistingData: true,
          }),
        );
        try {
          await opfs_call(writable.truncate(checked_number(changes.size)));
        } finally {
          await opfs_call(writable.close());
        }
        // Truncation changes the backing file, so its native timestamp becomes
        // authoritative unless this setattr also supplies an explicit mtime.
        current.metadata.mtime_override = false;
      }
      if (changes.mode !== undefined) {
        current.metadata.mode = (current.metadata.mode & 0o170000) | (changes.mode & 0o7777);
      }
      if (changes.uid !== undefined) current.metadata.uid = changes.uid;
      if (changes.gid !== undefined) current.metadata.gid = changes.gid;
      if (changes.atime !== undefined) {
        current.metadata.atime = changes.atime === "now" ? now() : changes.atime;
      }
      if (changes.mtime !== undefined) {
        current.metadata.mtime = changes.mtime === "now" ? now() : changes.mtime;
        current.metadata.mtime_override = true;
      }
      if (changes.ctime !== undefined) current.metadata.ctime = changes.ctime;
      else current.metadata.ctime = now();
      return await this.getattr(current);
    });
  }

  async open(node: Node, flags: number) {
    const current = this.#as_node(node);
    if (current.handle.kind !== "file") {
      throw new FSError("EISDIR");
    }
    if (flags & OpenFlags.TRUNCATE) {
      await this.setattr(current, { size: 0n });
    }
    return current;
  }

  create(parent: Node, name: string, flags: number, context: FSCreateContext) {
    return this.#exclusive(() => this.#create(parent, name, flags, context));
  }

  async #create(parent: Node, name: string, flags: number, context: FSCreateContext) {
    name = validate_name(name);
    const parent_node = this.#as_node(parent);
    const directory = this.#directory(parent);
    const existing = await this.#child(directory, name);
    if (existing) {
      if (flags & OpenFlags.EXCLUSIVE) {
        throw new FSError("EEXIST");
      }
      if (existing.kind !== "file") {
        throw new FSError("EISDIR");
      }
    }
    const file = existing ?? (await opfs_call(directory.getFileHandle(name, { create: true })));
    const node = this.#remember([...parent_node.parts, name], file);
    if (!existing) {
      node.metadata.mode = FileType.file | (context.mode & 0o7777);
      node.metadata.uid = context.uid;
      node.metadata.gid = context.gid;
    }
    if (flags & OpenFlags.TRUNCATE) await this.setattr(node, { size: 0n });
    return { node, handle: node };
  }

  async read(node: Node, _handle: Node, offset: bigint, length: number) {
    const current = this.#as_node(node);
    if (current.handle.kind !== "file") {
      throw new FSError("EISDIR");
    }
    const file = await opfs_call((current.handle as FileSystemFileHandle).getFile());
    current.metadata.atime = now();
    return new Uint8Array(
      await opfs_call(
        file.slice(checked_number(offset), checked_number(offset) + length).arrayBuffer(),
      ),
    );
  }

  async write(node: Node, _handle: Node, offset: bigint, data: Uint8Array) {
    const current = this.#as_node(node);
    return await this.#mutate(current, async () => {
      this.#as_node(node);
      if (current.handle.kind !== "file") {
        throw new FSError("EISDIR");
      }
      const writable = await opfs_call(
        (current.handle as FileSystemFileHandle).createWritable({
          keepExistingData: true,
        }),
      );
      try {
        await opfs_call(writable.seek(checked_number(offset)));
        const copy = new Uint8Array(data.byteLength);
        copy.set(data);
        await opfs_call(writable.write(copy.buffer));
      } finally {
        await opfs_call(writable.close());
      }
      current.metadata.mtime = now();
      current.metadata.mtime_override = false;
      current.metadata.ctime = current.metadata.mtime;
      return data.byteLength;
    });
  }

  // OPFS commits each write when its writable closes, so a file is durable by
  // the time `write` resolves; flush and fsync have nothing left to do.
  async flush() {}

  async fsync() {}

  async opendir(node: Node) {
    this.#directory(node);
    return node;
  }

  readdir(node: Node, _handle: Node): Promise<FSDirectoryEntry<Node>[]> {
    return this.#exclusive(() => this.#readdir(node));
  }

  async #readdir(node: Node): Promise<FSDirectoryEntry<Node>[]> {
    const current = this.#as_node(node);
    const result: FSDirectoryEntry<Node>[] = [];
    for await (const [name, handle] of this.#directory(node).entries()) {
      const child = this.#remember([...current.parts, name], handle);
      result.push({ name, node: child, mode: child.metadata.mode });
    }
    return result;
  }

  mkdir(parent: Node, name: string, context: FSCreateContext) {
    return this.#exclusive(() => this.#mkdir(parent, name, context));
  }

  async #mkdir(parent: Node, name: string, context: FSCreateContext) {
    name = validate_name(name);
    const parent_node = this.#as_node(parent);
    if (await this.#child(this.#directory(parent), name)) {
      throw new FSError("EEXIST");
    }
    const handle = await opfs_call(
      this.#directory(parent).getDirectoryHandle(name, { create: true }),
    );
    const node = this.#remember([...parent_node.parts, name], handle);
    node.metadata.mode = FileType.directory | (context.mode & 0o7777);
    node.metadata.uid = context.uid;
    node.metadata.gid = context.gid;
    return node;
  }

  unlink(parent: Node, name: string) {
    return this.#exclusive(() => this.#unlink(parent, name));
  }

  async #unlink(parent: Node, name: string) {
    name = validate_name(name);
    const child = await this.#lookup(parent, name);
    if (!child) throw new FSError("ENOENT");
    if (this.#as_node(child).handle.kind !== "file") {
      throw new FSError("EISDIR");
    }
    await opfs_call(this.#directory(parent).removeEntry(name));
    this.#forget([...this.#as_node(parent).parts, name]);
  }

  rmdir(parent: Node, name: string) {
    return this.#exclusive(() => this.#rmdir(parent, name));
  }

  async #rmdir(parent: Node, name: string) {
    name = validate_name(name);
    const child = await this.#lookup(parent, name);
    if (!child) throw new FSError("ENOENT");
    if (this.#as_node(child).handle.kind !== "directory") {
      throw new FSError("ENOTDIR");
    }
    await opfs_call(this.#directory(parent).removeEntry(name));
    this.#forget([...this.#as_node(parent).parts, name]);
  }

  async #copy(source: FileSystemHandle, destination: FileSystemDirectoryHandle, name: string) {
    if (source.kind === "file") {
      const input = await opfs_call((source as FileSystemFileHandle).getFile());
      const output = await opfs_call(destination.getFileHandle(name, { create: true }));
      const writable = await opfs_call(output.createWritable());
      // pipeTo closes the destination after success and aborts it on failure,
      // without materializing the complete file in memory. Only closing it
      // changes the file, so one that is there already is replaced at once.
      await opfs_call(input.stream().pipeTo(writable));
      return output;
    }
    const output = await opfs_call(destination.getDirectoryHandle(name, { create: true }));
    for await (const [child_name, child] of (source as FileSystemDirectoryHandle).entries()) {
      await this.#copy(child, output, child_name);
    }
    return output;
  }

  rename(old_parent: Node, old_name: string, new_parent: Node, new_name: string) {
    return this.#exclusive(() => this.#rename(old_parent, old_name, new_parent, new_name));
  }

  // Whether two paths that both exist are one entry, on a disk that ignores
  // case as those of macOS and Windows do. isSameEntry() cannot tell, because
  // it may compare only the paths.
  async #same_entry(left: string[], right: string[]) {
    // Folds more than any disk does, since the listings below decide.
    const fold = (parts: string[]) => parts.join("/").toLowerCase().toUpperCase().normalize();
    if (fold(left) !== fold(right)) return false;
    for (const [depth, name] of left.entries()) {
      const other = right[depth]!;
      if (name === other) continue;
      const parent = this.#nodes.get(left.slice(0, depth).join("/"))!;
      const names = new Set<string>();
      for await (const [listed] of this.#directory(parent).entries()) names.add(listed);
      if (names.has(name) && names.has(other)) return false;
    }
    return true;
  }

  async #rename(old_parent: Node, old_name: string, new_parent: Node, new_name: string) {
    old_name = validate_name(old_name);
    new_name = validate_name(new_name);
    this.#as_node(old_parent);
    this.#as_node(new_parent);
    if (old_parent === new_parent && old_name === new_name) return;
    const source = await this.#lookup(old_parent, old_name);
    if (!source) throw new FSError("ENOENT");
    const source_node = this.#as_node(source);
    const old_parts = [...old_parent.parts, old_name];
    const new_parts = [...new_parent.parts, new_name];
    if (
      source_node.handle.kind === "directory" &&
      new_parts.length > old_parts.length &&
      (await this.#same_entry(old_parts, new_parts.slice(0, old_parts.length)))
    ) {
      throw new FSError("EINVAL", "cannot move a directory into itself");
    }

    // Rename copies the source and then removes it, so a write landing on the
    // source after its data was copied would be lost. Every file the copy
    // reads that a guest can write has a node here: guests reach files only
    // through lookup, create and readdir, which cannot run until this rename
    // finishes. Hold each moving node's mutation lock, which waits for writes
    // and truncations in flight and queues new ones until the nodes point at
    // the copy.
    const old_key = old_parts.join("/");
    const moved = [...this.#nodes].filter(
      ([key]) => key === old_key || key.startsWith(`${old_key}/`),
    );
    const existing = await this.#lookup(new_parent, new_name);
    if (existing && (await this.#same_entry(old_parts, new_parts))) {
      // Removing the old name after the copy would remove the only entry.
      throw new FSError("EEXIST", "both names are the same entry on a disk that ignores case");
    }
    const releases: (() => void)[] = [];
    try {
      for (const [, node] of moved) releases.push(await this.#acquire(node));
      // A write in flight to a replaced file must not land on its replacement.
      if (existing) releases.push(await this.#acquire(existing));
      await this.#move(old_parent, old_name, new_parent, new_name, source_node, existing, moved);
    } finally {
      for (const release of releases) release();
    }
  }

  async #move(
    old_parent: Node,
    old_name: string,
    new_parent: Node,
    new_name: string,
    source_node: Node,
    existing: Node | undefined,
    moved: [string, Node][],
  ) {
    const old_parts = [...old_parent.parts, old_name];
    const new_parts = [...new_parent.parts, new_name];
    const destination = this.#directory(new_parent);
    if (existing) {
      if (source_node.handle.kind === "directory" && existing.handle.kind !== "directory") {
        throw new FSError("ENOTDIR");
      }
      if (source_node.handle.kind === "file" && existing.handle.kind !== "file") {
        throw new FSError("EISDIR");
      }
      if (existing.handle.kind === "directory") {
        // Fails unless the directory is empty, as rename must.
        await opfs_call(destination.removeEntry(new_name));
        this.#forget(new_parts);
      }
    }

    let copied: FileSystemHandle;
    try {
      copied = await this.#copy(source_node.handle, destination, new_name);
    } catch (error) {
      // A file that was there still has its old contents.
      if (existing?.handle.kind !== "file") {
        await destination.removeEntry(new_name, { recursive: true }).catch(() => {});
      }
      throw error;
    }
    this.#forget(new_parts);
    // Keep the copy if this fails, as part of the source may be gone by then.
    await opfs_call(this.#directory(old_parent).removeEntry(old_name, { recursive: true }));

    moved.sort(([, left], [, right]) => left.parts.length - right.parts.length);
    for (const [key, node] of moved) {
      const relative = node.parts.slice(old_parts.length);
      let handle: FileSystemHandle = copied;
      for (const component of relative) {
        if (handle.kind !== "directory") throw new FSError("EIO");
        const child = await this.#child(handle as FileSystemDirectoryHandle, component);
        if (!child) throw new FSError("EIO");
        handle = child;
      }
      node.handle = handle;
      this.#nodes.delete(key);
      node.parts = [...new_parts, ...relative];
      this.#nodes.set(node.parts.join("/"), node);
    }
  }
}
