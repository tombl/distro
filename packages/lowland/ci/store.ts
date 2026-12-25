// SPDX-License-Identifier: MIT

// Where CI keeps finished builds. Every place has a store's own layout,
// objects/<hash> and refs/<key>, so publishing one is copying files.

import { copyFile, link, mkdir, readdir, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { decode_index, decode_result } from "../src/build/records.ts";
import type { Store } from "../src/build/store.ts";
import { type Hash, MissingObject, type TreeEntry, decode_tree } from "../src/build/tree.ts";
import { diskStore } from "../src/node/disk-store.ts";

export interface Places {
  /** Results made here. */
  built: string;
  /** Copies of what other places supplied, shared by a job's processes. */
  fetched: string;
  /** Results of this run's other jobs, or of earlier runs for a pull request. */
  finished?: readonly string[];
  /** What main has built already. */
  cache?: string;
}

/**
 * Reads $LOWLAND_FETCHED, $LOWLAND_FINISHED (directories separated like
 * PATH) and $LOWLAND_CACHE.
 */
export function places_from_env(built: string, env = process.env): Places {
  return {
    built,
    fetched: env.LOWLAND_FETCHED || built,
    finished: env.LOWLAND_FINISHED?.split(delimiter).filter(Boolean),
    cache: env.LOWLAND_CACHE || undefined,
  };
}

export interface CiStore extends Store {
  /** Whether this run, or one it started from, has the object without main's results. */
  unpublished(hash: Hash): Promise<boolean>;
  /** The step results read or written so far: each key's record, and whether main has it. */
  readonly used: ReadonlyMap<Hash, { record: Hash; published: boolean }>;
  /** Copies a file into the fetched objects. */
  add(blob: Blob): Promise<Hash>;
}

// The engine also keeps a list of packs for each composed tree. That only
// serves prebuilt() and is made again whenever the tree is.
const is_result = async (blob: Blob) => (await blob.slice(0, 4).text()) === "LWR1";

/**
 * Reads look at main's results before `finished`, so what main has built
 * leaves a pull request's own cache.
 */
export function ci_store(places: Places): CiStore {
  const built = diskStore(places.built);
  const fetched = places.fetched === places.built ? built : diskStore(places.fetched);
  const finished = (places.finished ?? []).map((directory) => diskStore(directory));
  const cache = places.cache ? diskStore(places.cache) : undefined;
  const locals = [...new Set([built, fetched, ...finished, ...(cache ? [cache] : [])])];
  const used = new Map<Hash, { record: Hash; published: boolean }>();

  const file = async (hash: Hash) => {
    for (const store of locals) {
      const path = await store.file(hash);
      if (path) return path;
    }
    return undefined;
  };
  const get = async (hash: Hash) => {
    for (const store of locals) {
      const blob = await store.get(hash);
      if (blob) return blob;
    }
    return undefined;
  };

  return {
    writable: true,
    async unpublished(hash) {
      for (const store of [built, ...finished]) if (await store.file(hash)) return true;
      return false;
    },
    used,
    get,
    file,
    add: (blob) => fetched.put(blob),
    async put(blob, hash) {
      return built.put(blob, hash);
    },
    async discard(hash) {
      for (const store of locals) await store.discard!(hash);
    },
    async getRef(key) {
      const sources = [
        () => built.getRef(key),
        async () => (cache ? cache.getRef(key) : undefined),
        ...finished.map((store) => () => store.getRef(key)),
      ];
      for (const [i, source] of sources.entries()) {
        const record = await source();
        const blob = record && (await get(record));
        if (!blob) continue;
        if (await is_result(blob)) used.set(key, { record, published: i === 1 });
        return record;
      }
      return undefined;
    },
    async putRef(key, record) {
      const blob = await built.get(record);
      if (blob && (await is_result(blob))) used.set(key, { record, published: false });
      await built.putRef(key, record);
    },
  };
}

/**
 * Every object the results in `records` need: the records, their
 * directories, packs and indexes, and the files in no pack. Only the
 * objects that name others are read.
 */
export async function closure(
  records: Iterable<Hash>,
  read: (hash: Hash) => Promise<Blob | undefined>,
): Promise<Set<Hash>> {
  const found = new Set<Hash>();
  const indexes = new Map<Hash, Promise<ReadonlySet<Hash>>>();
  const slots = limiter(32);
  const bytes = (hash: Hash) =>
    slots(async () => {
      const blob = await read(hash);
      if (!blob) throw new MissingObject(`the store has no object ${hash}`);
      return new Uint8Array(await blob.arrayBuffer());
    });
  const index = (hash: Hash) => {
    let files = indexes.get(hash);
    if (!files) {
      files = bytes(hash).then((data) => new Set(decode_index(data).keys()));
      indexes.set(hash, files);
    }
    return files;
  };
  const trees = new Map<Hash, Promise<readonly TreeEntry[]>>();
  const tree = (hash: Hash) => {
    let entries = trees.get(hash);
    if (!entries) {
      entries = bytes(hash).then(decode_tree);
      trees.set(hash, entries);
    }
    return entries;
  };
  await Promise.all(
    [...new Set(records)].map(async (record) => {
      found.add(record);
      const { output, packs } = decode_result(await bytes(record));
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
        await Promise.all((await tree(entry.hash)).map(visit));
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

/**
 * Makes `directory` a store of `results` and everything they need, plus
 * whichever `extra` objects were made here. Objects in `leave` stay out.
 */
export async function export_results(
  store: CiStore,
  results: ReadonlyMap<Hash, Hash>,
  directory: string,
  { extra = [], leave = [] }: { extra?: Iterable<Hash>; leave?: Iterable<Hash> } = {},
): Promise<void> {
  await rm(directory, { recursive: true, force: true });
  const objects = await closure(results.values(), store.get);
  for (const hash of extra) if (await store.unpublished(hash)) objects.add(hash);
  for (const hash of leave) objects.delete(hash);
  // Make both even if there is nothing to put in them, for tools that copy them.
  for (const kind of ["objects", "refs"]) await mkdir(join(directory, kind), { recursive: true });
  for (const hash of objects) {
    if (!(await store.get(hash))) throw new MissingObject(`the store has no object ${hash}`);
    const file = (await store.file!(hash))!;
    const path = join(directory, "objects", hash);
    await link(file, path).catch(() => copyFile(file, path));
  }
  const target = diskStore(directory);
  for (const [key, record] of results) await target.putRef(key, record);
}

/** The directories in `parent`, for artifacts downloaded side by side. */
export async function subdirectories(parent: string): Promise<string[]> {
  const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(parent, entry.name))
    .sort();
}
