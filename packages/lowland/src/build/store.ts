// SPDX-License-Identifier: MIT

import { download, platform } from "./platform.ts";
import { type Hash, MissingObject, check_hash, is_hash } from "./tree.ts";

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
   * Removes the object if its bytes don't have this hash, as when
   * a crash or a full disk cut the file short.
   */
  discard?(hash: Hash): Promise<void>;
}

/**
 * The error for objects that can't be read as what they should be.
 * Those that are damaged become missing, so another store or a rebuild can
 * supply them.
 */
export async function damaged(
  store: Store,
  hashes: readonly Hash[],
  message: string,
): Promise<MissingObject> {
  for (const hash of hashes) await store.discard?.(hash);
  return new MissingObject(message);
}

/**
 * The bytes of a tree, record or pack index, or `undefined` if the store lacks
 * it. One that was cut short can still decode, with entries missing, and what
 * is built from it would be cached. So check it against its hash first.
 */
export async function read_object(
  store: Store,
  hash: Hash,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const blob = await store.get(hash, signal);
  if (!blob) return undefined;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if ((await platform.sha256(bytes)) !== hash)
    throw await damaged(store, [hash], `the object ${hash} is damaged`);
  return bytes;
}

function read_only(name: string): never {
  throw new Error(`${name} is a read-only store`);
}

/** The hash in a ref. One that was cut short is no ref at all, so its step runs again. */
export function parse_ref(text: string): Hash | undefined {
  const hash = text.trim();
  return is_hash(hash) ? hash : undefined;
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
      // The file behind a blob can change or go, so keep the bytes themselves.
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const actual = await platform.sha256(bytes);
      if (hash !== undefined && actual !== hash)
        throw new Error(`expected an object with hash ${hash}, got ${actual}`);
      if (!objects.has(actual)) objects.set(actual, new Blob([bytes]));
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
 * host covers. One that fails the check counts as missing. Browsers need the
 * host to send CORS headers.
 */
export function httpStore(url: string | URL): Store {
  const base = new URL(url);
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  return {
    writable: false,
    ...http_reader(base),
    put: () => read_only(base.href),
    putRef: () => read_only(base.href),
  };
}

/** What a request resolves to, or `undefined` if the server has no such file. */
export async function if_found<T>(answer: Promise<T>): Promise<T | undefined> {
  try {
    return await answer;
  } catch (error) {
    if ((error as { status?: number }).status === 404) return undefined;
    throw error;
  }
}

/** Reads the layout that {@link httpStore} describes, below a URL that ends in a slash. */
export function http_reader(base: URL, fetch?: typeof globalThis.fetch) {
  const request = (path: string, signal?: AbortSignal) =>
    if_found(download(new URL(path, base), signal, fetch));
  return {
    async get(hash, signal) {
      check_hash(hash);
      const blob = await request(`objects/${hash}`, signal);
      return blob && (await platform.sha256_blob(blob)) === hash ? blob : undefined;
    },
    async getRef(key, signal) {
      check_hash(key, "key");
      return parse_ref((await (await request(`refs/${key}`, signal))?.text()) ?? "");
    },
  } satisfies Partial<Store>;
}

const layers = new WeakMap<Store, readonly Store[]>();

/**
 * Look up a ref and its record: the record's hash, and what it decodes to. A
 * dangling ref in one layer mustn't mask a usable result in another. Only read
 * the record here, leaving trees, indexes and packs for the first consumer of
 * their bytes.
 */
export async function read_record<T>(
  store: Store,
  key: Hash,
  decode: (bytes: Uint8Array) => T,
  signal: AbortSignal,
): Promise<{ readonly hash: Hash; readonly value: T } | undefined> {
  for (const layer of layers.get(store) ?? [store]) {
    signal.throwIfAborted();
    const hash = await layer.getRef(key, signal);
    if (hash === undefined) continue;
    const bytes = await read_object(store, hash, signal);
    if (bytes) return { hash, value: decode(bytes) };
  }
  return undefined;
}

/**
 * Reads try each store in turn. Objects are copied on demand into the first
 * writable store, unless they are in local files already. Refs stay in the
 * store that supplied them: reading a result record alone doesn't make its
 * files available offline. Writes go to the first writable store.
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
        if (local && store !== local && !(await store.file?.(hash))) {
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
      for (const store of stores) {
        const url = await store.file?.(hash);
        if (url) return url;
      }
      return undefined;
    },
    async discard(hash) {
      for (const store of stores) await store.discard?.(hash);
    },
  };
  layers.set(
    overlay,
    stores.flatMap((store) => layers.get(store) ?? [store]),
  );
  return overlay;
}
