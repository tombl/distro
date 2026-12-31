// SPDX-License-Identifier: MIT

import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import * as fs from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type Built, store_trees } from "../build/build.ts";
import type { BuildResult } from "../build/index.ts";
import type { TreeEntry } from "../build/tree.ts";
import { files } from "../build/materialize.ts";
import { ROOT_MODE } from "../build/tree.ts";

/** Whether a file can be written to a path with these stats. */
export const replaceable = (stats?: Stats) => stats === undefined || stats.isFile();

/**
 * Writes a result to a path, preserving links and ordinary permissions. A file
 * replaces another at once, and anything else needs a new path.
 */
export async function extract(
  result: BuildResult,
  destination: string | URL,
  signal?: AbortSignal,
) {
  const { built, store } = result;
  const trees = store_trees(store);
  const final = typeof destination === "string" ? resolve(destination) : fileURLToPath(destination);
  const old = await fs.lstat(final).catch(() => undefined);
  if (old && !(built.kind === "file" && replaceable(old)))
    throw new Error(`${destination} already exists`);
  // Written beside its place and then renamed, so an interrupted run leaves
  // nothing there that would stop the next one.
  const path = `${final}.${randomUUID()}`;
  const read = files(store, built.packs, signal);
  // Create every path exclusively, including the root. A link in the host
  // or the archive is never used as a parent. Drop set-id bits on the host,
  // but keep a directory's sticky bit: without it, /tmp is open to all.
  let created = false;
  const modes: [string, number][] = [];
  const write = async (at: string, entry: Built | TreeEntry) => {
    signal?.throwIfAborted();
    if (entry.kind === "symlink") return fs.symlink(entry.target, at);
    if (entry.kind === "file") {
      const data = await read(entry.hash, entry.size);
      const handle = await fs.open(at, "wx", 0o600);
      created = true;
      try {
        await handle.writeFile(data.stream());
        await handle.chmod(entry.mode & 0o777);
      } finally {
        await handle.close();
      }
      return;
    }
    await fs.mkdir(at, { mode: 0o700 });
    created = true;
    for (const child of await trees.read(entry.hash, signal)) {
      if (sep === "\\" && /[\\:]/.test(child.name))
        throw new Error(`invalid Windows filename: ${child.name}`);
      await write(resolve(at, child.name), child);
    }
    modes.push([at, entry.kind === "tree" ? ROOT_MODE : entry.mode & 0o1777]);
  };
  // Leave directories private and writable until the last file succeeds,
  // then apply permissions from the leaves up.
  try {
    await write(path, built);
    for (const [at, mode] of modes) await fs.chmod(at, mode);
    await fs.rename(path, final);
  } catch (error) {
    if (created) await fs.rm(path, { recursive: true, force: true });
    throw error;
  }
}
