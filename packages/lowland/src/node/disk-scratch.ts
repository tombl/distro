// SPDX-License-Identifier: MIT

import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Scratch } from "../build/scratch.ts";
import { NodeFS } from "./fs.ts";

/**
 * Scratch directories for `build()` kept in a local directory, by default
 * `$XDG_CACHE_HOME/lowland/scratch`. Each id gets its own subdirectory,
 * which machines write to directly, so builds and processes sharing a
 * directory share their caches as they run. Its files belong to the user
 * running the build, so commands can't change their owner.
 *
 * Nothing is evicted beyond what the tools do themselves. Delete the
 * directory while no build is using it to start afresh. Needs Node.
 */
export function diskScratch(
  directory: string | URL = join(
    process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
    "lowland",
    "scratch",
  ),
): Scratch {
  const root =
    typeof directory === "string" && !directory.startsWith("file:")
      ? resolve(directory)
      : fileURLToPath(directory);
  return {
    async open(id) {
      // Hash the id, so none can name a path outside the root or match
      // another on a case-insensitive file system. Machines choose the modes
      // of what they write, setuid included, so keep other users out.
      const path = join(
        root,
        createHash("sha256").update(`lowland.build.scratch/1\0${id}`).digest("hex"),
      );
      await mkdir(path, { recursive: true, mode: 0o700 });
      return new NodeFS(path);
    },
  };
}
