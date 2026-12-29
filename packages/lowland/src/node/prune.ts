// SPDX-License-Identifier: MIT

import { openAsBlob } from "node:fs";
import * as fs from "node:fs/promises";
import { closures } from "../build/closure.ts";
import { decode_locations, is_result } from "../build/records.ts";
import { type Hash, MissingObject } from "../build/tree.ts";
import type { DiskStore } from "./disk-store.ts";

const DAY = 24 * 60 * 60 * 1000;

/**
 * Deletes the results that no build has used for 30 days, and files that no
 * result needs. Does nothing if it ran in the last day.
 *
 * A build may have just read a result that this deletes, so the files that
 * the result needs stay until the next time.
 */
export async function prune(store: DiskStore, now = Date.now()): Promise<void> {
  const age = async (url: URL) =>
    now - ((await fs.stat(url).catch(() => undefined))?.ctimeMs ?? now);
  const list = async (directory: URL) =>
    (await fs.readdir(directory)).map((name) => ({ name, url: new URL(name, directory) }));
  const last = new URL("pruned", store.directory);
  const stats = await fs.stat(last).catch(() => undefined);
  if (stats && now - stats.mtimeMs < DAY) return;
  await fs.writeFile(last, "");

  // Not with the store's own methods, which would mark everything as used.
  const read = async (hash: Hash) => {
    try {
      return await openAsBlob(new URL(`objects/${hash}`, store.directory));
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") throw error;
      return undefined;
    }
  };
  const needed = new Set<Hash>();
  const needed_by = closures(read);
  const check = async (ref: URL) => {
    // Another process can be deleting the same files.
    const record = (await fs.readFile(ref, "utf8").catch(() => "")).trim();
    const blob = record && (await read(record));
    if (!blob) return false;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    try {
      const hashes = is_result(bytes)
        ? await needed_by(record)
        : decode_locations(bytes).flatMap(({ pack, index }) => [pack, index]);
      for (const hash of [record, ...hashes]) needed.add(hash);
    } catch (error) {
      if (error instanceof MissingObject) return false;
      throw error;
    }
    return (await age(ref)) <= 30 * DAY;
  };
  await Promise.all(
    (await list(new URL("refs/", store.directory))).map(async ({ url }) => {
      if (!(await check(url))) await fs.rm(url, { force: true });
    }),
  );
  // A build can pick up a file between the check and the deletion here. If one
  // of its steps is already running from the file, that build fails, saying it
  // could not read from the store. Running it again works: a missing file is
  // fetched or built again.
  for (const { name, url } of await list(new URL("objects/", store.directory)))
    if (!needed.has(name) && (await age(url)) > 30 * DAY) await fs.rm(url, { force: true });
  for (const { url } of await list(new URL("tmp/", store.directory)))
    if ((await age(url)) > DAY) await fs.rm(url, { force: true });
}
