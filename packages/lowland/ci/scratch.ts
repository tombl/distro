// SPDX-License-Identifier: MIT

// Compiler caches in GitHub's Actions cache. An entry can't be changed once
// saved, so each job that compiles saves a whole new one. This keeps them
// small: diskScratch() gives each package a directory, and reusing a file
// updates its modification time.

import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

export interface ScratchFile {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
}

/** Every file in a scratch directory, with paths relative to it. */
export async function scratch_files(directory: string): Promise<ScratchFile[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(
    () => [],
  );
  return Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const file = join(entry.parentPath, entry.name);
        const { size, mtimeMs } = await stat(file);
        return { path: file.slice(directory.length + 1), size, mtimeMs };
      }),
  );
}

/**
 * Trims each package's directory to its `limit` most recently used bytes.
 * Files unchanged since `restored` was listed are removed first: a pull
 * request gets those from main, so saving them again only takes space.
 */
export async function trim_scratch(
  directory: string,
  { limit, restored = [] }: { limit: number; restored?: readonly ScratchFile[] },
): Promise<{ files: number; bytes: number }> {
  const known = new Map(restored.map((file) => [file.path, file.mtimeMs]));
  const used = new Map<string, number>();
  let files = 0;
  let bytes = 0;
  const newest = (await scratch_files(directory)).sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const file of newest) {
    const id = file.path.split("/", 1)[0]!;
    const total = (used.get(id) ?? 0) + file.size;
    if (known.get(file.path) === file.mtimeMs || total > limit) {
      await rm(join(directory, file.path));
      continue;
    }
    used.set(id, total);
    files++;
    bytes += file.size;
  }
  return { files, bytes };
}
