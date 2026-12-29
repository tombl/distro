// SPDX-License-Identifier: MIT

// Where CI keeps finished builds. Every place has a store's own layout,
// objects/<hash> and refs/<key>, so publishing one is copying files.

import { copyFile, link, mkdir, readdir, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { closures } from "../src/build/closure.ts";
import { is_result } from "../src/build/records.ts";
import type { Store } from "../src/build/store.ts";
import { type Hash, MissingObject } from "../src/build/tree.ts";
import { diskStore } from "../src/node/disk-store.ts";
import { seed_hashes } from "./build.ts";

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

/** Reads $LOWLAND_FINISHED (directories separated like PATH) and $LOWLAND_CACHE. */
export function places_from_env(built: string, env = process.env): Places {
  return {
    built,
    fetched: fileURLToPath(diskStore().directory),
    finished: env.LOWLAND_FINISHED?.split(delimiter).filter(Boolean),
    cache: env.LOWLAND_CACHE || undefined,
  };
}

export interface CiStore extends Store {
  /** Whether this run, or one it started from, has the object without main's results. */
  unpublished(hash: Hash): Promise<boolean>;
  /** The step results read or written so far: each key's record, and whether main has it. */
  readonly used: ReadonlyMap<Hash, { record: Hash; published: boolean }>;
}

// The engine also keeps a list of packs for each composed tree. That only
// serves prebuilt() and is made again whenever the tree is.
const has_result = async (blob: Blob) =>
  is_result(new Uint8Array(await blob.slice(0, 4).arrayBuffer()));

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

  // A shard gets the seeds from elsewhere, and a plan needs none.
  const seeds = new Set(seed_hashes());
  const needed_by = closures(get);
  const is_complete = async (record: Hash) => {
    try {
      for (const hash of await needed_by(record))
        if (!seeds.has(hash) && !(await file(hash))) return false;
      return true;
    } catch (error) {
      if (error instanceof MissingObject) return false;
      throw error;
    }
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
        // Nothing here may ever read what a result has lost, so look now.
        if (!blob || !(await is_complete(record))) continue;
        if (await has_result(blob)) used.set(key, { record, published: i === 1 });
        return record;
      }
      return undefined;
    },
    async putRef(key, record) {
      const blob = await built.get(record);
      if (blob && (await has_result(blob))) used.set(key, { record, published: false });
      await built.putRef(key, record);
    },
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
  const needed = await Promise.all([...results.values()].map(closures(store.get)));
  const objects = new Set(needed.flatMap((hashes) => [...hashes]));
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
