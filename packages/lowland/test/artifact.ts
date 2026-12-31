// SPDX-License-Identifier: MIT

import { type Artifact, build, type BuildResult } from "../src/build/index.ts";
import { diskScratch, diskStore } from "../src/node/index.ts";

/** Builds an artifact, or finds it where `lowland build` keeps its results. */
export const build_artifact = (artifact: Artifact): Promise<BuildResult> =>
  build(artifact, {
    store: diskStore(),
    scratch: diskScratch(),
    onProgress(event) {
      if (event.type === "start") console.error(`building ${event.label ?? "a step"}`);
    },
  });

/** The bytes of a file that an artifact builds to. */
export async function read_artifact(artifact: Artifact): Promise<Uint8Array<ArrayBuffer>> {
  const result = await build_artifact(artifact);
  return new Uint8Array(await (await result.read()).arrayBuffer());
}
