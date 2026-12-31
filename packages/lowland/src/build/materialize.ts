// SPDX-License-Identifier: MIT

import type { BlockStorage } from "../devices/block.ts";
import { concatStorage, type MountDirectory, mountImage, type MountNode } from "../erofs/index.ts";
import type { Built, Trees } from "./build.ts";
import { BUILD_DATE } from "./config.ts";
import { platform } from "./platform.ts";
import { decode_index, type PackRef } from "./records.ts";
import { damaged, read_object, type Store } from "./store.ts";
import { type Hash, MissingObject, ROOT_MODE } from "./tree.ts";

// Open each pack and decode its index at most once per traversal. The index
// is a claim about the bytes of a file, so check it against the tree before
// exposing those bytes to a guest or writing them to the host.
export function files(store: Store, packs: readonly PackRef[], signal?: AbortSignal) {
  const indexes = new Map<Hash, ReturnType<typeof decode_index>>();
  const opened = new Map<Hash, Blob>();
  return async (hash: Hash, size: number): Promise<Blob> => {
    for (const ref of packs) {
      signal?.throwIfAborted();
      let index = indexes.get(ref.index);
      if (!index) {
        const bytes = await read_object(store, ref.index, signal);
        if (!bytes) continue;
        index = decode_index(bytes);
        indexes.set(ref.index, index);
      }
      const extents = index.get(hash);
      if (!extents) continue;
      let pack = opened.get(ref.pack);
      if (!pack) {
        pack = await store.get(ref.pack, signal);
        if (!pack) continue;
        opened.set(ref.pack, pack);
      }
      const bad = (message: string) => damaged(store, [ref.pack, ref.index], message);
      let total = 0;
      const parts: Blob[] = [];
      for (const [offset, length] of extents) {
        total += length;
        if (
          !Number.isSafeInteger(total) ||
          total > size ||
          (offset >= 0 && offset + length > pack.size)
        ) {
          throw await bad(`invalid extent of ${hash} in pack ${ref.pack}`);
        }
        parts.push(offset < 0 ? zeroes(length) : pack.slice(offset, offset + length));
      }
      if (total !== size)
        throw await bad(`pack ${ref.pack} has ${total} bytes of ${hash}, not ${size}`);
      const blob = parts.length === 1 ? parts[0]! : new Blob(parts);
      if ((await platform.sha256_blob(blob)) !== hash)
        throw await bad(`pack ${ref.pack} has incorrect bytes for ${hash}`);
      return blob;
    }
    const blob = await store.get(hash, signal);
    if (!blob) throw new MissingObject(`the store has no file ${hash}`);
    if (blob.size !== size || (await platform.sha256_blob(blob)) !== hash)
      throw await damaged(store, [hash], `the file ${hash} is damaged`);
    return blob;
  };
}

function zeroes(length: number) {
  const chunk = new Blob([new Uint8Array(Math.min(length, 65536))]);
  const parts = [];
  while (length > 0) {
    parts.push(length >= chunk.size ? chunk : chunk.slice(0, length));
    length -= chunk.size;
  }
  return new Blob(parts);
}

/**
 * Use one segment per distinct file. Slices point into their original
 * packs, but even a raw block read cannot see files hidden by a union,
 * pack metadata or padding. Disk layout depends only on the tree.
 */
export async function disk(built: Built, store: Store, trees: Trees, signal?: AbortSignal) {
  if (built.kind !== "tree") throw new TypeError(`disk() needs a tree, got a ${built.kind}`);
  const read = files(store, built.packs, signal);
  const segments: Blob[] = [];
  const by_hash = new Map<Hash, number>();
  const directory = async (hash: Hash, mode: number): Promise<MountDirectory> => {
    const entries = new Map<string, MountNode>();
    for (const entry of await trees.read(hash, signal)) {
      signal?.throwIfAborted();
      if (entry.kind === "dir") {
        entries.set(entry.name, await directory(entry.hash, entry.mode));
      } else if (entry.kind === "symlink") {
        entries.set(entry.name, { type: "symlink", target: entry.target, mtime: BUILD_DATE });
      } else {
        const { size, mode, hash } = entry;
        let segment = by_hash.get(hash);
        if (segment === undefined) {
          segment = segments.length;
          by_hash.set(hash, segment);
          segments.push(await read(hash, size));
        }
        if (segments[segment]!.size !== size)
          throw new Error(`inconsistent sizes for file ${hash}`);
        entries.set(entry.name, {
          type: "file",
          size,
          mode,
          mtime: BUILD_DATE,
          extents: size ? [{ segment, offset: 0 }] : [],
        });
      }
    }
    return { type: "directory", mode, mtime: BUILD_DATE, entries };
  };
  const root = await directory(built.hash, ROOT_MODE);
  signal?.throwIfAborted();
  const { metadata } = mountImage(root, {
    segments: segments.map((blob) => blob.size),
    deviceTable: false,
  });
  return concatStorage([metadata, ...segments.map(whole)]);
}

/** A disk pads a part that reads short with zeros, which would pass for the file's bytes. */
function whole(blob: Blob): BlockStorage {
  return {
    capacity: blob.size,
    async read(offset, target) {
      const slice = blob.slice(offset, offset + target.byteLength);
      const bytes = new Uint8Array(await slice.arrayBuffer());
      if (bytes.byteLength !== target.byteLength)
        throw new Error(`a file read short: ${bytes.byteLength} of ${target.byteLength} bytes`);
      target.set(bytes);
      return bytes.byteLength;
    },
  };
}
