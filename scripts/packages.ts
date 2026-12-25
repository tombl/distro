// SPDX-License-Identifier: MIT

// Builds the recipes of packages/lowland/src/pkgs in machines on this computer,
// and keeps what they make in .cache.

import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import {
  type Artifact,
  build,
  type BuildEvent,
  machineExecutor,
  type Store,
} from "../packages/lowland/src/build/index.ts";
import { diskStore } from "../packages/lowland/src/node/store.ts";

export const CACHE = join(import.meta.dirname, "../.cache/packages");

/** Each machine's CPUs. A step runs again if this changes. Set `$LOWLAND_CPUS` to choose. */
const CPUS = Number(process.env.LOWLAND_CPUS) || 4;
/** What a machine with a large link in it uses. */
const MEMORY = 4 * 1024 ** 3;

/** Machines to run at a time. Set `$LOWLAND_JOBS` to choose. */
export const JOBS =
  Number(process.env.LOWLAND_JOBS) ||
  Math.max(1, Math.min(Math.floor(availableParallelism() / 2), Math.floor(totalmem() / MEMORY)));

const store = diskStore(join(CACHE, "store"));
/** What the builds of this program asked the store for. */
const used = new Set<string>();
const watched: Store = {
  get(hash) {
    used.add(hash);
    return store.get(hash);
  },
  async put(contents) {
    const hash = await store.put(contents);
    used.add(hash);
    return hash;
  },
  getResult(key) {
    used.add(key);
    return store.getResult(key);
  },
  putResult(key, result) {
    used.add(key);
    return store.putResult(key, result);
  },
};

/** Deletes everything from the store that the builds of this program didn't use. */
export async function prune_store() {
  for (const kind of ["contents", "results"]) {
    const directory = join(CACHE, "store", kind);
    for (const name of await readdir(directory))
      if (!used.has(name)) await rm(join(directory, name));
  }
}

/** Builds an artifact, and writes the output of each step to a file in `.cache`. */
export async function build_packages(artifact: Artifact, on_event?: (event: BuildEvent) => void) {
  const logs = join(CACHE, "logs");
  await mkdir(logs, { recursive: true });
  const outputs = new Map<string, Uint8Array[]>();
  const writes: Promise<void>[] = [];
  const save = (label: string) => {
    const output = outputs.get(label);
    if (output)
      writes.push(
        writeFile(join(logs, `${label.replaceAll("/", "_")}.log`), Buffer.concat(output)),
      );
  };
  try {
    return await build(artifact, {
      store: watched,
      executor: machineExecutor({ cpus: CPUS }),
      jobs: JOBS,
      onProgress(event) {
        if (event.type === "start") outputs.set(event.label, []);
        if (event.type === "log") outputs.get(event.label)?.push(event.output);
        if (event.type === "done") save(event.label);
        on_event?.(event);
      },
    });
  } catch (error) {
    for (const label of outputs.keys()) save(label);
    throw error;
  } finally {
    await Promise.all(writes);
  }
}
