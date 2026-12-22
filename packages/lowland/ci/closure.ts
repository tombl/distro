// SPDX-License-Identifier: MIT

import { decodeIndex, decodeResult } from "../src/build/records.ts";
import { type Hash, MissingObject, type TreeEntry, decodeTree } from "../src/build/tree.ts";

/**
 * Every object the results in `records` need: the records, their
 * directories, packs and indexes, and the files in no pack. Only the
 * objects that name others are read. `lost` is told of each one missing,
 * which is an error without it.
 */
export async function closure(
  records: Iterable<Hash>,
  read: (hash: Hash) => Promise<Blob | undefined>,
  lost?: (hash: Hash) => void,
): Promise<Set<Hash>> {
  const found = new Set<Hash>();
  const indexes = new Map<Hash, Promise<ReadonlySet<Hash>>>();
  const slots = limiter(32);
  const bytes = (hash: Hash) =>
    slots(async () => {
      const blob = await read(hash);
      if (blob) return new Uint8Array(await blob.arrayBuffer());
      if (!lost) throw new MissingObject(`the store has no object ${hash}`);
      lost(hash);
      return undefined;
    });
  const index = (hash: Hash) => {
    let files = indexes.get(hash);
    if (!files) {
      files = bytes(hash).then((data) => new Set(data && decodeIndex(data).keys()));
      indexes.set(hash, files);
    }
    return files;
  };
  const trees = new Map<Hash, Promise<readonly TreeEntry[] | undefined>>();
  const tree = (hash: Hash) => {
    let entries = trees.get(hash);
    if (!entries) {
      entries = bytes(hash).then((data) => data && decodeTree(data));
      trees.set(hash, entries);
    }
    return entries;
  };
  await Promise.all(
    [...new Set(records)].map(async (record) => {
      found.add(record);
      const data = await bytes(record);
      if (!data) return;
      const { output, packs } = decodeResult(data);
      for (const pack of packs) found.add(pack.pack).add(pack.index);
      const indexes = await Promise.all(packs.map((pack) => index(pack.index)));
      // Results can share a directory whose files are packed in only one of
      // them, so each walks it with its own packs.
      const seen = new Set<Hash>();
      const visit = async (entry: TreeEntry): Promise<void> => {
        if (entry.kind === "symlink") return;
        if (entry.kind === "file") {
          if (!indexes.some((files) => files.has(entry.hash))) found.add(entry.hash);
          return;
        }
        if (seen.has(entry.hash)) return;
        seen.add(entry.hash);
        found.add(entry.hash);
        await Promise.all((await tree(entry.hash))?.map(visit) ?? []);
      };
      await visit(output);
    }),
  );
  return found;
}

/** Runs at most `count` tasks at once. */
export function limiter(count: number) {
  let free = count;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (free > 0) free--;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}
