// SPDX-License-Identifier: MIT

/** A SHA-256 as 64 lowercase hexadecimal digits. */
export type Hash = string;

/**
 * Where builds keep what they make: contents by their SHA-256, and what each
 * step made by the step's key. Everything can be made again, so anything in a
 * store can be deleted between builds.
 */
export interface Store {
  /** The contents with this hash. */
  get(hash: Hash): Promise<Blob | undefined>;
  /** Keeps some contents and returns their hash. */
  put(contents: Blob): Promise<Hash>;
  /** What was recorded for a key. */
  getResult(key: Hash): Promise<string | undefined>;
  /** Records the result for a key, in place of any before it. */
  putResult(key: Hash, result: string): Promise<void>;
}

export async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<Hash> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A store that is gone when the program ends. */
export function memoryStore(): Store {
  const contents = new Map<Hash, Blob>();
  const results = new Map<Hash, string>();
  return {
    async get(hash) {
      return contents.get(hash);
    },
    async put(blob) {
      const hash = await sha256(new Uint8Array(await blob.arrayBuffer()));
      contents.set(hash, blob);
      return hash;
    },
    async getResult(key) {
      return results.get(key);
    },
    async putResult(key, result) {
      results.set(key, result);
    },
  };
}
