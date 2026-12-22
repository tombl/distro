// SPDX-License-Identifier: MIT

import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { Store } from "../build/index.ts";
import { diskStore } from "../node/disk-store.ts";

/** Where CI on main publishes its builds. */
export const PUBLISHED_CACHE = new URL("https://cache.low.land/");

/**
 * A store that a build can lose. After three failed tries it answers as if it
 * were empty, all of it at once: a result whose files can't be read is no use.
 */
export function optionalStore(store: Store, warn: (error: unknown) => void): Store {
  let lost = false;
  const ask = async <T>(request: () => Promise<T>, signal?: AbortSignal) => {
    for (const delay of [500, 2000, undefined]) {
      if (lost) return undefined;
      try {
        return await request();
      } catch (error) {
        signal?.throwIfAborted();
        if (delay) await setTimeout(delay, undefined, { signal });
        else if (!lost) {
          lost = true;
          warn(error);
        }
      }
    }
    return undefined;
  };
  return {
    ...store,
    get: (hash, signal) => ask(() => store.get(hash, signal), signal),
    getRef: (key, signal) => ask(() => store.getRef(key, signal), signal),
  };
}

const WEEK = 7 * 24 * 60 * 60 * 1000;

// A hot result can point at an old pack. Expire a whole generation together
// so evicting a file can never strand a result that still refers to it.
export async function buildCache(directory?: string, now = Date.now()) {
  // A caller-supplied store may contain irreplaceable inputs or be shared
  // with an embedder. Only manage the CLI's own disposable cache.
  if (directory !== undefined) return { store: diskStore(directory), async close() {} };

  const root = join(
    process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
    "lowland",
    "build",
    "cli",
  );
  const week = Math.floor(now / WEEK);
  const current = join(root, `week-${week}`);
  await mkdir(current, { recursive: true });
  const pin = join(current, `build-${process.pid}-${randomUUID()}`);
  await writeFile(pin, "", { flag: "wx" });

  // Keep builds already running across a rollover alive. A killed build
  // may have left its marker behind. Retry locked or busy directories later.
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const match = /^week-([0-9]+)$/.exec(entry.name);
    if (!entry.isDirectory() || !match || Number(match[1]) >= week) continue;
    const path = join(root, entry.name);
    try {
      if (!(await readdir(path)).some(inUse)) await rm(path, { recursive: true, force: true });
    } catch {
      // Concurrent cleanup and files held open by another process are fine.
    }
  }
  return { store: diskStore(current), close: () => rm(pin, { force: true }) };
}

function inUse(name: string) {
  const pid = /^build-(\d+)-/.exec(name);
  if (!pid) return false;
  try {
    process.kill(Number(pid[1]), 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
