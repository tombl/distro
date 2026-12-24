// SPDX-License-Identifier: MIT

// How tests build the images and programs they boot. A result is built once
// and then read from the store, and only builds are cached: every assertion
// runs every time.

import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { workStore } from "../ci/store.ts";
import { type Artifact, type BuildResult, build as build_artifact } from "../src/build/index.ts";
import { extract } from "../src/cli/extract.ts";
import { diskScratch } from "../src/node/index.ts";

const store = workStore();
const scratch = diskScratch();

/** Builds an artifact, naming each step that has to run. */
export function build(artifact: Artifact, whole = false): Promise<BuildResult> {
  return build_artifact(artifact, {
    store,
    whole,
    scratch,
    jobs: Number(process.env.LOWLAND_JOBS || 2),
    onProgress(event) {
      if (event.type === "start") console.error(`building ${event.label ?? "a step"}`);
    },
  });
}

/** The bytes of a file: a result itself, or the file at `path` in a tree. */
export async function read(result: BuildResult, path?: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await (await result.read(path)).arrayBuffer());
}

/** Builds an artifact and writes it to `path` on the host, replacing what was there. */
export async function write(artifact: Artifact, path: string): Promise<void> {
  const result = await build(artifact, true);
  await mkdir(dirname(path), { recursive: true });
  await rm(path, { recursive: true, force: true });
  await extract(result, path);
}
