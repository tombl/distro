// SPDX-License-Identifier: MIT

import type { FS, FSCreateContext } from "../../src/devices/index.ts";
import { SystemError } from "../../src/machine/index.ts";

interface Node {
  mode: number;
  mtime: bigint;
  data: Uint8Array;
  size: number;
  children: Map<string, Node>;
}

const make = (mode: number): Node => ({
  mode,
  mtime: process.hrtime.bigint(),
  data: new Uint8Array(),
  size: 0,
  children: new Map(),
});

/**
 * A filesystem that does as little as it can, all of it synchronously. What
 * an operation costs on it is the cost of the device and the guest.
 */
export function memoryFS() {
  const root = make(0o040755);
  const getattr = (node: Node) => {
    const time = {
      seconds: node.mtime / 1_000_000_000n,
      nanoseconds: Number(node.mtime % 1_000_000_000n),
    };
    return { mode: node.mode, size: BigInt(node.size), mtime: time, ctime: time };
  };
  const remove = (parent: Node, name: string) => {
    if (!parent.children.delete(name)) throw new SystemError("ENOENT");
  };
  return {
    root,
    lookup: (parent: Node, name: string) => parent.children.get(name),
    getattr,
    setattr(node: Node, { mode, size }: { mode?: number; size?: bigint }) {
      if (mode !== undefined) node.mode = (node.mode & 0o170000) | (mode & 0o7777);
      if (size !== undefined) node.size = Number(size);
      return getattr(node);
    },
    mkdir(parent: Node, name: string, { mode }: FSCreateContext) {
      const node = make(0o040000 | (mode & 0o7777));
      parent.children.set(name, node);
      return node;
    },
    create(parent: Node, name: string, _flags: number, { mode }: FSCreateContext) {
      if (parent.children.has(name)) throw new SystemError("EEXIST");
      const node = make(0o100000 | (mode & 0o7777));
      parent.children.set(name, node);
      return { node, handle: node };
    },
    open: (node: Node) => node,
    opendir: (node: Node) => node,
    readdir: (node: Node) =>
      Array.from(node.children, ([name, node]) => ({ name, node, mode: node.mode })),
    read: (node: Node, _handle: Node, offset: bigint, length: number) =>
      node.data.subarray(Number(offset), Math.min(Number(offset) + length, node.size)),
    write(node: Node, _handle: Node, offset: bigint, data: Uint8Array) {
      const end = Number(offset) + data.length;
      if (end > node.data.length) {
        const grown = new Uint8Array(Math.max(end, node.data.length * 2));
        grown.set(node.data);
        node.data = grown;
      }
      node.data.set(data, Number(offset));
      node.size = Math.max(node.size, end);
      node.mtime = process.hrtime.bigint();
      return data.length;
    },
    flush() {},
    fsync() {},
    unlink: remove,
    rmdir: remove,
    rename(from: Node, old: string, to: Node, name: string) {
      const node = from.children.get(old);
      if (!node) throw new SystemError("ENOENT");
      from.children.delete(old);
      to.children.set(name, node);
    },
  } satisfies FS<Node, Node>;
}
