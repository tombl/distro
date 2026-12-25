// SPDX-License-Identifier: MIT

import { randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import { link, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { type Hash, sha256, type Store } from "../build/store.ts";

function if_missing(error: unknown): undefined {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

/** A store in a directory. Any number of builds can use one at the same time. */
export function diskStore(directory: string): Store {
  const contents = path.join(directory, "contents");
  const results = path.join(directory, "results");
  const temporary = path.join(directory, "temporary");
  let made: Promise<unknown> | undefined;

  /** Writes a file that then replaces `target`, or only appears there if nothing is. */
  const write = async (target: string, data: Uint8Array | string, replace: boolean) => {
    await (made ??= Promise.all(
      [contents, results, temporary].map((path) => mkdir(path, { recursive: true })),
    ));
    const file = path.join(temporary, randomUUID());
    try {
      await writeFile(file, data);
      if (replace) await rename(file, target);
      else await link(file, target);
    } catch (error) {
      if (replace || (error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    } finally {
      await rm(file, { force: true });
    }
  };

  return {
    async get(hash) {
      const file = path.join(contents, hash);
      return (await stat(file).catch(if_missing)) && openAsBlob(file);
    },
    async put(blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const hash: Hash = await sha256(bytes);
      const file = path.join(contents, hash);
      const existing = await stat(file).catch(if_missing);
      // Blobs of a file can't be read once it is replaced, so do that only if
      // a crash cut it short.
      if (existing?.size !== bytes.length) await write(file, bytes, existing !== undefined);
      return hash;
    },
    async getResult(key) {
      return readFile(path.join(results, key), "utf8").catch(if_missing);
    },
    async putResult(key, result) {
      await write(path.join(results, key), result, true);
    },
  };
}
