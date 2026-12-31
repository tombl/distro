// SPDX-License-Identifier: MIT

import { type Artifact, build, type BuildResult, overlayStore } from "../src/build/index.ts";
import { published_cache } from "../src/cli/cache.ts";
import { diskScratch, diskStore } from "../src/node/index.ts";

/** Where `lowland build` finds what is built already. */
export const finished_builds = overlayStore(diskStore(), published_cache(console.error));

/** Builds an artifact, or finds it where `lowland build` does. */
export const build_artifact = (artifact: Artifact): Promise<BuildResult> =>
  build(artifact, {
    store: finished_builds,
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
