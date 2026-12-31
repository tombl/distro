// SPDX-License-Identifier: MIT

import { type Artifact, build } from "../src/build/index.ts";
import { diskScratch, diskStore } from "../src/node/index.ts";

/** Builds a file, or finds it where `lowland build` keeps its results. */
export async function read_artifact(artifact: Artifact): Promise<Uint8Array<ArrayBuffer>> {
  const result = await build(artifact, {
    store: diskStore(),
    scratch: diskScratch(),
    onProgress(event) {
      if (event.type === "start") console.error(`building ${event.label ?? "a step"}`);
    },
  });
  return new Uint8Array(await (await result.read()).arrayBuffer());
}
