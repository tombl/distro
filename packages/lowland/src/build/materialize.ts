// SPDX-License-Identifier: MIT

import { concatStorage, type MountDirectory, mountImage, type MountNode } from "../erofs/index.ts";
import type { Built, Trees } from "./build.ts";
import { platform } from "./platform.ts";
import { decodeIndex, type PackRef } from "./records.ts";
import { damaged, type Store } from "./store.ts";
import { type Hash, MissingObject, ROOT_MODE } from "./tree.ts";

/** How much of a pack to read at once when checking the small files in it. */
const RUN_BYTES = 4 << 20;

/** A file's bytes before anything has checked them. */
interface Found {
  readonly hash: Hash;
  readonly blob: Blob;
  /** Set for a file in a pack. The store checked any other. */
  readonly pack?: Blob;
  /** Where the file is in its pack, if it is there in one piece. */
  readonly offset?: number;
  /** The error for bytes that don't have the file's hash. */
  bad?(): Promise<MissingObject>;
}

// Open each pack and decode its index at most once per traversal. The index
// is a claim about the bytes of a file, so check it against the tree before
// exposing those bytes to a guest or writing them to the host.
export function finder(store: Store, packs: readonly PackRef[], signal?: AbortSignal) {
  const indexes = new Map<Hash, ReturnType<typeof decodeIndex>>();
  const opened = new Map<Hash, Blob>();
  const find = async (hash: Hash, size: number): Promise<Found> => {
    for (const ref of packs) {
      signal?.throwIfAborted();
      let index = indexes.get(ref.index);
      if (!index) {
        const blob = await store.get(ref.index, signal);
        if (!blob) continue;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        try {
          index = decodeIndex(bytes);
        } catch (error) {
          throw await damaged(store, [ref.index], `cannot read the pack index ${ref.index}`, error);
        }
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
      const offset = extents.length === 1 && extents[0]![0] >= 0 ? extents[0]![0] : undefined;
      return {
        hash,
        blob: parts.length === 1 ? parts[0]! : new Blob(parts),
        pack,
        offset,
        bad: () => bad(`pack ${ref.pack} has incorrect bytes for ${hash}`),
      };
    }
    const blob = await store.get(hash, signal);
    if (!blob) throw new MissingObject(`the store has no file ${hash}`);
    if (blob.size !== size)
      throw await damaged(store, [hash], `file ${hash} has ${blob.size} bytes, not ${size}`);
    return { hash, blob };
  };

  // Asking for each of a toolchain's thousands of small files costs far more
  // than hashing them, so read those near each other in one go.
  const check = async (found: Iterable<Found>) => {
    const runs = new Map<Blob, (Found & { offset: number })[]>();
    const check_hash = async (file: Found, hash: Hash | Promise<Hash>) => {
      if ((await hash) !== file.hash) throw await file.bad!();
    };
    for (const file of found) {
      const { pack, offset, blob } = file;
      if (!pack) continue;
      signal?.throwIfAborted();
      if (offset === undefined || blob.size > RUN_BYTES) {
        await check_hash(file, platform.sha256Blob(blob));
        continue;
      }
      if (!runs.has(pack)) runs.set(pack, []);
      runs.get(pack)!.push({ ...file, offset });
    }
    for (const [pack, files] of runs) {
      files.sort((a, b) => a.offset - b.offset);
      for (let first = 0, last = 0; first < files.length; first = last) {
        signal?.throwIfAborted();
        const start = files[first]!.offset;
        let end = start;
        for (; last < files.length; last++) {
          const { offset, blob } = files[last]!;
          if (offset + blob.size > start + RUN_BYTES) break;
          end = Math.max(end, offset + blob.size);
        }
        const bytes = new Uint8Array(await pack.slice(start, end).arrayBuffer());
        for (const file of files.slice(first, last)) {
          const at = file.offset - start;
          await check_hash(file, platform.sha256(bytes.subarray(at, at + file.blob.size)));
        }
      }
    }
  };
  return { find, check };
}

/** Reads files one at a time, each checked. */
export function files(store: Store, packs: readonly PackRef[], signal?: AbortSignal) {
  const { find, check } = finder(store, packs, signal);
  return async (hash: Hash, size: number): Promise<Blob> => {
    const file = await find(hash, size);
    await check([file]);
    return file.blob;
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
 *
 * The disk comes back before its files are checked: nothing may mount it until
 * `checked` settles. A caller must handle its rejection.
 */
export async function unchecked_disk(
  built: Built,
  store: Store,
  trees: Trees,
  signal?: AbortSignal,
) {
  if (built.kind !== "tree") throw new TypeError(`disk() needs a tree, got a ${built.kind}`);
  const { find, check } = finder(store, built.packs, signal);
  const segments: Found[] = [];
  const by_hash = new Map<Hash, number>();
  const directory = async (hash: Hash, mode: number): Promise<MountDirectory> => {
    const entries = new Map<string, MountNode>();
    for (const entry of await trees.read(hash, signal)) {
      signal?.throwIfAborted();
      if (entry.kind === "dir") {
        entries.set(entry.name, await directory(entry.hash, entry.mode));
      } else if (entry.kind === "symlink") {
        entries.set(entry.name, { type: "symlink", target: entry.target });
      } else {
        const { size, mode, hash } = entry;
        let segment = by_hash.get(hash);
        if (segment === undefined) {
          segment = segments.length;
          by_hash.set(hash, segment);
          segments.push(await find(hash, size));
        }
        if (segments[segment]!.blob.size !== size)
          throw new Error(`inconsistent sizes for file ${hash}`);
        entries.set(entry.name, {
          type: "file",
          size,
          mode,
          extents: size ? [{ segment, offset: 0 }] : [],
        });
      }
    }
    return { type: "directory", mode, entries };
  };
  const root = await directory(built.hash, ROOT_MODE);
  signal?.throwIfAborted();
  const { metadata } = mountImage(root, {
    segments: segments.map(({ blob }) => blob.size),
    deviceTable: false,
  });
  const storage = concatStorage([metadata, ...segments.map(({ blob }) => blob)]);
  return { storage, checked: check(segments) };
}

/** A tree as a disk whose files have all been checked. */
export async function disk(built: Built, store: Store, trees: Trees, signal?: AbortSignal) {
  const { storage, checked } = await unchecked_disk(built, store, trees, signal);
  await checked;
  return storage;
}
