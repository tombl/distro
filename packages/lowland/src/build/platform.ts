// SPDX-License-Identifier: MIT

// The seam between web APIs and Node builtins for the build system, chosen at
// runtime by the presence of process.getBuiltinModule, as in machine/ and
// guest/, so bundlers only ever see the web path.

import { type Hash, to_hex } from "./tree.ts";

/**
 * An entry from walking a host path. Modes are normalized: files
 * are 0755 if executable and 0644 otherwise, and directories 0755, so the
 * umask doesn't change a tree.
 */
export type HostEntry =
  | { path: string; kind: "file"; mode: number; read(): Promise<Blob> }
  | { path: string; kind: "dir"; mode: number }
  | { path: string; kind: "symlink"; target: string };

export interface Platform {
  /** The SHA-256 of bytes. Synchronous where the platform allows it. */
  sha256(bytes: Uint8Array): Hash | Promise<Hash>;
  /** The SHA-256 of a blob's bytes, streamed where the platform allows it. */
  sha256_blob(blob: Blob): Promise<Hash>;
  /** The bytes a URL names: a `file:` URL's file in Node, otherwise a fetch. */
  read(url: URL, signal?: AbortSignal): Promise<Blob>;
  /**
   * The entry at a host path, at path "", then if it is a directory every
   * entry under it, parents first.
   */
  walk(url: URL): AsyncIterable<HostEntry>;
}

/** Milliseconds before each new attempt at a download. */
const RETRY_DELAYS = [500, 3000];
/** The same after a 429: a server that counts requests takes longer to forget them. */
const LIMITED_DELAYS = [15_000, 30_000, 60_000];

// GitHub sometimes answers 403 for a file that anyone can download, and serves
// it a moment later.
const BUSY = new Set([403, 408, 429, 500, 502, 503, 504]);

/** Resolves early if the signal aborts, without leaving a timer that keeps Node running. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });
}

const under_way = new Map<string, { blob: Promise<Blob>; signal: AbortSignal | undefined }>();

/**
 * Downloads a URL, trying again if the connection fails or the server is busy.
 * Callers that want the same URL at once share one download. The error for an
 * answer that isn't a download has its `status`.
 */
export async function download(url: URL, signal?: AbortSignal, request = fetch): Promise<Blob> {
  for (;;) {
    signal?.throwIfAborted();
    let current = under_way.get(url.href);
    if (!current) {
      const blob = attempts(url, signal, request).finally(() => under_way.delete(url.href));
      under_way.set(url.href, (current = { blob, signal }));
    }
    try {
      return await current.blob;
    } catch (error) {
      // If only the caller that started it was cancelled, start again.
      if (!current.signal?.aborted) throw error;
    }
  }
}

/** The body of the answer to a request, which is made again if it fails or the server is busy. */
export async function attempts(
  url: URL,
  signal: AbortSignal | undefined,
  request: typeof fetch,
  method = "GET",
): Promise<Blob> {
  for (let attempt = 0; ; attempt++) {
    let reason: string;
    let status: number | undefined;
    try {
      const response = await request(url, { signal });
      // A server can cut a response off, so this reads the whole body.
      if (response.ok) return await response.blob();
      await response.body?.cancel();
      reason = `${response.status} ${response.statusText}`;
      status = response.status;
    } catch (error) {
      signal?.throwIfAborted();
      // Node says only "fetch failed" or "terminated", and why in the cause.
      const { cause, message } = error as Error;
      reason = cause instanceof Error ? cause.message || message : message;
    }
    const delay = (status === 429 ? LIMITED_DELAYS : RETRY_DELAYS)[attempt];
    if (delay === undefined || (status !== undefined && !BUSY.has(status)))
      throw Object.assign(new Error(`${method} ${url.href}: ${reason}`), { status });
    await wait(delay, signal);
    signal?.throwIfAborted();
  }
}

const web: Platform = {
  async sha256(bytes) {
    return to_hex(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)),
    );
  },
  async sha256_blob(blob) {
    return to_hex(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())));
  },
  read: (url, signal) => download(url, signal),
  // eslint-disable-next-line require-yield
  async *walk(url) {
    throw new TypeError(`reading the host path ${url.href} needs Node`);
  },
};

interface Hasher {
  update(data: Uint8Array): Hasher;
  digest(encoding: "hex"): string;
}

interface Stats {
  mode: number;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

interface NodeModules {
  "node:crypto": { createHash(algorithm: "sha256"): Hasher };
  "node:fs": {
    openAsBlob(path: URL | string): Promise<Blob>;
    createReadStream(
      path: URL | string,
      options: { highWaterMark: number },
    ): AsyncIterable<Uint8Array>;
  };
  "node:fs/promises": {
    lstat(path: URL | string): Promise<Stats>;
    readdir(path: URL | string): Promise<string[]>;
    readlink(path: URL | string): Promise<string>;
  };
}

interface NodeProcess {
  getBuiltinModule?<K extends keyof NodeModules>(id: K): NodeModules[K];
}

function node(process: Required<Pick<NodeProcess, "getBuiltinModule">> & NodeProcess): Platform {
  const { createHash } = process.getBuiltinModule("node:crypto");
  const { openAsBlob, createReadStream } = process.getBuiltinModule("node:fs");
  const { lstat, readdir, readlink } = process.getBuiltinModule("node:fs/promises");

  return {
    sha256: (bytes) => createHash("sha256").update(bytes).digest("hex"),
    async sha256_blob(blob) {
      // A 1 MiB stream from the file, if the blob is one, is twice as fast as
      // Blob.stream() from openAsBlob.
      const path = (blob as { path?: URL }).path;
      if (blob.size < 1 << 20)
        return createHash("sha256")
          .update(new Uint8Array(await blob.arrayBuffer()))
          .digest("hex");
      const hash = createHash("sha256");
      if (path)
        for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 }))
          hash.update(chunk);
      else
        for await (const chunk of blob.stream() as unknown as AsyncIterable<Uint8Array>)
          hash.update(chunk);
      return hash.digest("hex");
    },
    async read(url, signal) {
      if (url.protocol !== "file:") {
        return download(url, signal, async (input, init) => {
          const response = await fetch(input, init);
          if (response.status !== 406) return response;
          // Node labels requests Sec-Fetch-Mode: cors, as if a web page made
          // them, and GitLab won't serve its archives to other sites' pages. It
          // accepts same-origin, a mode that can't follow redirects.
          await response.body?.cancel();
          return fetch(input, { ...init, mode: "same-origin" });
        });
      }
      const blob = await openAsBlob(url);
      Object.defineProperty(blob, "path", { value: url });
      return blob;
    },
    async *walk(url) {
      if (url.protocol !== "file:")
        throw new TypeError(`host() takes a file: URL, got ${url.href}`);
      const entry = async (target: URL, path: string): Promise<HostEntry> => {
        const stats = await lstat(target);
        if (stats.isDirectory()) return { path, kind: "dir", mode: 0o755 };
        if (stats.isFile()) {
          const mode = stats.mode & 0o111 ? 0o755 : 0o644;
          return { path, kind: "file", mode, read: () => openAsBlob(target) };
        }
        if (stats.isSymbolicLink())
          return { path, kind: "symlink", target: await readlink(target) };
        throw new TypeError(`${target.href}: only files, directories and symlinks can be built`);
      };
      const visit = async function* (dir: URL, prefix: string): AsyncGenerator<HostEntry> {
        for (const name of (await readdir(dir)).sort()) {
          const child = await entry(new URL(encodeURIComponent(name), dir), `${prefix}/${name}`);
          yield child;
          if (child.kind === "dir")
            yield* visit(new URL(`${encodeURIComponent(name)}/`, dir), child.path);
        }
      };
      const root = await entry(new URL(url.href.replace(/\/+$/, "")), "");
      yield root;
      if (root.kind === "dir")
        yield* visit(url.href.endsWith("/") ? url : new URL(`${url.href}/`), "");
    },
  };
}

const node_process = (globalThis as { process?: NodeProcess }).process;

export const platform: Platform = node_process?.getBuiltinModule
  ? node(node_process as Required<Pick<NodeProcess, "getBuiltinModule">> & NodeProcess)
  : web;
