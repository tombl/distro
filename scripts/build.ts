// SPDX-License-Identifier: MIT
// How this repository's scripts and tests build recipes. Finished packages
// come from the stores that packages/lowland/ci/store.ts describes: in a
// checkout, that is ~/.cache/lowland/build, and CI names its own.
//
//   node scripts/build.ts MODULE PATH
//
// writes a module's default export to PATH.
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ci_store, type CiStore, places_from_env } from "../packages/lowland/ci/store.ts";
import {
  type Artifact,
  type BuildResult,
  build as build_artifact,
} from "../packages/lowland/src/build/index.ts";
import { extract } from "../packages/lowland/src/cli/extract.ts";
import { diskScratch, diskStore } from "../packages/lowland/src/node/index.ts";

let store: CiStore | undefined;

/** Builds an artifact, naming each step that has to run. */
export function build(artifact: Artifact): Promise<BuildResult> {
  return build_artifact(artifact, {
    store: (store ??= ci_store(
      places_from_env(process.env.LOWLAND_BUILT || fileURLToPath(diskStore().directory)),
    )),
    scratch: diskScratch(),
    jobs: Number(process.env.LOWLAND_JOBS || 2),
    onProgress(event) {
      if (event.type === "start") console.error(`building ${event.label ?? "a step"}`);
    },
  });
}

/** Builds an artifact and writes it to `path`, replacing what was there. */
export async function write(artifact: Artifact, path: string): Promise<void> {
  const result = await build(artifact);
  await mkdir(dirname(path), { recursive: true });
  // What was there stays until all of the new files are written.
  const written = `${path}.${randomUUID()}`;
  await extract(result, written);
  await rm(path, { recursive: true, force: true });
  await rename(written, path);
}

if (import.meta.main) {
  const [module, path, ...extra] = process.argv.slice(2);
  if (!module || !path || extra.length) throw new Error("usage: build.ts MODULE PATH");
  const { default: artifact } = await import(pathToFileURL(resolve(module)).href);
  await write(artifact, path);
}
