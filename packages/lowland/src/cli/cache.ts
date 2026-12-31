// SPDX-License-Identifier: MIT

import { type Store, httpStore } from "../build/index.ts";

/** Where our CI puts what it builds. */
export const PUBLISHED_CACHE = "https://cache.low.land/";

/**
 * The published cache, which a build can do without. If it can't be reached, it
 * answers from then on as if it were empty.
 */
export function published_cache(warn: (message: string) => void): Store {
  const store = httpStore(PUBLISHED_CACHE);
  let lost = false;
  const ask = async <T>(request: () => Promise<T>, signal?: AbortSignal) => {
    if (lost) return undefined;
    try {
      return await request();
    } catch (error) {
      signal?.throwIfAborted();
      if (!lost) warn(`going on without the shared cache: ${(error as Error).message}`);
      lost = true;
      return undefined;
    }
  };
  return {
    ...store,
    get: (hash, signal) => ask(() => store.get(hash, signal), signal),
    getRef: (key, signal) => ask(() => store.getRef(key, signal), signal),
  };
}
