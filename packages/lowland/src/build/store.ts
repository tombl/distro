// SPDX-License-Identifier: MIT

import { platform } from "./platform.ts";
import { type Hash, MissingObject, check_hash } from "./tree.ts";

/**
 * Where the build system keeps what it has built and fetched. Everything is
 * an object named by the hex SHA-256 of its bytes (files, tree objects,
 * packs and pack indexes) plus refs, which record that a step's key built
 * to an object. A store is small enough to sit on anything that serves
 * files: a local directory, a static HTTP host, a bucket or browser storage.
 */
export interface Store {
  /** Whether `put` and `putRef` work. */
  readonly writable: boolean;
  /** The object with this hash, or `undefined` if the store lacks it. */
  get(hash: Hash, signal?: AbortSignal): Promise<Blob | undefined>;
  /** Stores an object and resolves to its hash, checking `hash` if given. */
  put(blob: Blob, hash?: Hash): Promise<Hash>;
  /** The object recorded for a key, or `undefined`. */
  getRef(key: Hash, signal?: AbortSignal): Promise<Hash | undefined>;
  /** Records that a key built to an object. */
  putRef(key: Hash, hash: Hash): Promise<void>;
  /**
   * A `file:` URL of the object's bytes, if the store keeps them in a local
   * file, which a machine can attach without reading it into memory.
   */
  file?(hash: Hash): Promise<URL | undefined>;
  /**
   * @internal Removes the object if its bytes don't have this hash, as when
   * a crash or a full disk cut the file short.
   */
  discard?(hash: Hash): Promise<void>;
}

/**
 * @internal The error for objects that can't be read as what they should be.
 * Those that are damaged become missing, so another store or a rebuild can
 * supply them.
 */
export async function damaged(
  store: Store,
  hashes: readonly Hash[],
  message: string,
  cause?: unknown,
): Promise<MissingObject> {
  for (const hash of hashes) await store.discard?.(hash);
  return new MissingObject(message, { cause });
}

function read_only(name: string): never {
  throw new Error(`${name} is a read-only store`);
}

async function checked(blob: Blob, hash: Hash | undefined): Promise<Hash> {
  const actual = await platform.sha256Blob(blob);
  if (hash !== undefined && actual !== hash)
    throw new Error(`expected an object with hash ${hash}, got ${actual}`);
  return actual;
}

/** A store in memory, for tests, browsers and throwaway builds. */
export function memoryStore(): Store {
  const objects = new Map<Hash, Blob>();
  const refs = new Map<Hash, Hash>();
  return {
    writable: true,
    async get(hash) {
      return objects.get(hash);
    },
    async put(blob, hash) {
      const actual = await checked(blob, hash);
      if (!objects.has(actual)) objects.set(actual, blob);
      return actual;
    },
    async getRef(key) {
      return refs.get(key);
    },
    async putRef(key, hash) {
      check_hash(key, "key");
      check_hash(hash);
      refs.set(key, hash);
    },
  };
}

/**
 * A read-only store served over HTTP: `GET <url>/objects/<hash>` and
 * `GET <url>/refs/<key>`, whose body is a hash. Objects are checked against
 * their hash, so trusting the store means trusting its refs, which TLS to its
 * host covers. Browsers need it to send CORS headers.
 */
export function httpStore(url: string | URL): Store {
  const base = new URL(url);
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  const request = async (path: string, signal?: AbortSignal) => {
    const url = new URL(path, base);
    const response = await globalThis.fetch(url, { signal });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404) return undefined;
      throw new Error(`GET ${url.href}: ${response.status} ${response.statusText}`);
    }
    return response;
  };
  return {
    writable: false,
    async get(hash, signal) {
      check_hash(hash);
      const response = await request(`objects/${hash}`, signal);
      if (!response) return undefined;
      const blob = await response.blob();
      await checked(blob, hash);
      return blob;
    },
    async getRef(key, signal) {
      check_hash(key, "key");
      const hash = (await (await request(`refs/${key}`, signal))?.text())?.trim();
      if (hash !== undefined) check_hash(hash);
      return hash;
    },
    put: () => read_only(base.href),
    putRef: () => read_only(base.href),
  };
}

const layers = new WeakMap<Store, readonly Store[]>();

/**
 * @internal Look up a ref and its decoded record together. A dangling ref in one
 * layer mustn't mask a usable result in another. Only read the record here,
 * leaving trees, indexes and packs for the first consumer of their bytes.
 */
export async function read_record<T>(
  store: Store,
  key: Hash,
  decode: (bytes: Uint8Array) => T,
  signal: AbortSignal,
): Promise<T | undefined> {
  for (const layer of layers.get(store) ?? [store]) {
    signal.throwIfAborted();
    const hash = await layer.getRef(key, signal);
    if (hash === undefined) continue;
    const blob = await store.get(hash, signal);
    if (!blob) continue;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    try {
      return decode(bytes);
    } catch (error) {
      throw await damaged(store, [hash], `cannot read the record ${hash}`, error);
    }
  }
  return undefined;
}

/**
 * Reads try each store in turn. Objects are copied on demand into the first
 * writable store. Refs stay in the store that supplied them: reading a result
 * record alone doesn't make its files available offline. Writes go to the
 * first writable store.
 * With no writable store, builds that miss every store fail, which suits a
 * browser that only substitutes.
 */
export function overlayStore(...stores: Store[]): Store {
  if (stores.length === 0) throw new TypeError("overlayStore() needs at least one store");
  const local = stores.find((store) => store.writable);
  const overlay: Store = {
    writable: local !== undefined,
    async get(hash, signal) {
      for (const store of stores) {
        signal?.throwIfAborted();
        const blob = await store.get(hash, signal);
        if (!blob) continue;
        if (local && store !== local) {
          await local.put(blob, hash);
          return (await local.get(hash, signal)) ?? blob;
        }
        return blob;
      }
      return undefined;
    },
    async put(blob, hash) {
      if (!local) read_only("this overlay");
      return local.put(blob, hash);
    },
    async getRef(key, signal) {
      for (const store of stores) {
        const hash = await store.getRef(key, signal);
        if (hash !== undefined) return hash;
      }
      return undefined;
    },
    async putRef(key, hash) {
      if (!local) read_only("this overlay");
      return local.putRef(key, hash);
    },
    async file(hash) {
      return local?.file?.(hash);
    },
    async discard(hash) {
      await local?.discard?.(hash);
    },
  };
  layers.set(
    overlay,
    stores.flatMap((store) => layers.get(store) ?? [store]),
  );
  return overlay;
}
