// SPDX-License-Identifier: MIT

import { randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Hash, Store } from "../build/index.ts";
import { platform } from "../build/platform.ts";
import { check_hash } from "../build/tree.ts";

function missing(error: unknown): undefined {
  if ((error as { code?: string }).code !== "ENOENT") throw error;
  return undefined;
}

/** A store kept in a directory: `objects/<hash>`, `refs/<key>` and `tmp/`. */
export interface DiskStore extends Store {
  readonly directory: URL;
  file(hash: Hash): Promise<URL | undefined>;
  /**
   * Moves a file into the store, such as a build output the store's own
   * `temporary()` named, and resolves to its hash.
   */
  adopt(file: URL, hash?: Hash): Promise<Hash>;
  /** A fresh path inside the store, on the same file system as its objects. */
  temporary(): URL;
}

/**
 * A store in a local directory, by default `$XDG_CACHE_HOME/lowland/build`.
 * Writes go through a temporary file and a link or rename, so readers never see a
 * partial object and concurrent builds can share one store. Needs Node.
 */
export function diskStore(
  directory: string | URL = join(
    process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
    "lowland",
    "build",
  ),
): DiskStore {
  const root =
    typeof directory === "string" && !directory.startsWith("file:")
      ? pathToFileURL(directory)
      : new URL(directory);
  if (!root.href.endsWith("/")) root.href += "/";
  const objects = new URL("objects/", root);
  const refs = new URL("refs/", root);
  const tmp = new URL("tmp/", root);
  const ready = Promise.all([objects, refs, tmp].map((dir) => fs.mkdir(dir, { recursive: true })));
  // Every method waits for this and reports its error. Until one does, Node
  // would end the process for an error nobody has caught.
  ready.catch(() => undefined);
  const temporary = () => new URL(randomUUID(), tmp);

  const file = async (hash: Hash) => {
    check_hash(hash);
    await ready;
    const path = new URL(hash, objects);
    const stat = await fs.stat(path).catch(missing);
    if (!stat) return undefined;
    if (!stat.isFile()) throw new Error(`${path.href} is not a file`);
    return path;
  };

  const adopt = async (path: URL, hash?: Hash) => {
    await ready;
    let installed = false;
    try {
      const blob = await openAsBlob(path);
      Object.defineProperty(blob, "path", { value: path });
      const actual = await platform.sha256_blob(blob);
      if (hash !== undefined && actual !== hash)
        throw new Error(`expected an object with hash ${hash}, got ${actual}`);
      const target = new URL(actual, objects);
      if (path.href === target.href) return actual;
      // Never replace an existing object. openAsBlob readers check the
      // backing file for changes, even when the new bytes are identical.
      try {
        await fs.link(path, target);
      } catch (error) {
        if ((error as { code?: string }).code !== "EEXIST" || !(await file(actual))) throw error;
      }
      installed = true;
      return actual;
    } finally {
      if (installed || new URL(".", path).href === tmp.href) await fs.rm(path, { force: true });
    }
  };

  return {
    writable: true,
    directory: root,
    file,
    adopt,
    temporary,
    async get(hash) {
      const path = await file(hash);
      if (!path) return undefined;
      const blob = await openAsBlob(path);
      Object.defineProperty(blob, "path", { value: path });
      return blob;
    },
    async put(blob, hash) {
      if (hash !== undefined && (await file(hash))) {
        const actual = await platform.sha256_blob(blob);
        if (actual !== hash) throw new Error(`expected an object with hash ${hash}, got ${actual}`);
        return hash;
      }
      await ready;
      const path = temporary();
      try {
        await fs.writeFile(path, blob.stream() as unknown as AsyncIterable<Uint8Array>, {
          flag: "wx",
        });
      } catch (error) {
        await fs.rm(path, { force: true });
        throw error;
      }
      return adopt(path, hash);
    },
    async discard(hash) {
      const path = await file(hash);
      if (!path) return;
      const blob = await openAsBlob(path);
      Object.defineProperty(blob, "path", { value: path });
      if ((await platform.sha256_blob(blob)) !== hash) await fs.rm(path, { force: true });
    },
    async getRef(key) {
      check_hash(key, "key");
      await ready;
      const hash = (await fs.readFile(new URL(key, refs), "utf8").catch(missing))?.trim();
      if (hash !== undefined) check_hash(hash);
      return hash;
    },
    async putRef(key, hash) {
      check_hash(key, "key");
      check_hash(hash);
      await ready;
      const path = temporary();
      try {
        await fs.writeFile(path, `${hash}\n`, { flag: "wx" });
        await fs.rename(path, new URL(key, refs));
      } catch (error) {
        await fs.rm(path, { force: true });
        throw error;
      }
    },
  };
}
