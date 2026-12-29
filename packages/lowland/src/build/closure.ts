// SPDX-License-Identifier: MIT

import { limiter } from "./limiter.ts";
import { decode_index, decode_result } from "./records.ts";
import { type Hash, MissingObject, type TreeEntry, decode_tree } from "./tree.ts";

/**
 * Lists every object that a result needs, by the hash of its record: the
 * record, its directories, packs and indexes, and the files in no pack. Only
 * the objects that name others are read, and each of those once.
 */
export function closures(read: (hash: Hash) => Promise<Blob | undefined>) {
  const indexes = new Map<Hash, Promise<ReadonlySet<Hash>>>();
  const trees = new Map<Hash, Promise<readonly TreeEntry[]>>();
  const slots = limiter(32);
  const bytes = (hash: Hash) =>
    slots(async () => {
      const blob = await read(hash);
      if (!blob) throw new MissingObject(`the store has no object ${hash}`);
      return new Uint8Array(await blob.arrayBuffer());
    });
  const once = <T>(known: Map<Hash, Promise<T>>, hash: Hash, decode: (bytes: Uint8Array) => T) => {
    let value = known.get(hash);
    if (!value) known.set(hash, (value = bytes(hash).then(decode)));
    return value;
  };
  return async (record: Hash): Promise<Set<Hash>> => {
    const { output, packs } = decode_result(await bytes(record));
    const found = new Set([record, ...packs.flatMap(({ pack, index }) => [pack, index])]);
    const packed = await Promise.all(
      packs.map(({ index }) => once(indexes, index, (data) => new Set(decode_index(data).keys()))),
    );
    const visit = async (entry: TreeEntry): Promise<void> => {
      if (entry.kind === "symlink" || found.has(entry.hash)) return;
      if (entry.kind === "file") {
        if (!packed.some((files) => files.has(entry.hash))) found.add(entry.hash);
        return;
      }
      found.add(entry.hash);
      await Promise.all((await once(trees, entry.hash, decode_tree)).map(visit));
    };
    await visit(output);
    return found;
  };
}
