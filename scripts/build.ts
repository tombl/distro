// How this repository's scripts and tests build recipes. Finished packages
// come from the stores that packages/lowland/ci/store.ts describes: in a
// checkout, ~/.cache/lowland/build and then the published cache.
//
//   node scripts/build.ts MODULE PATH
//
// writes a module's default export to PATH.
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type Artifact, type BuildResult, build as buildArtifact } from "lowland/build";
import { diskScratch } from "lowland/node";
import { type CiStore, ciStore, placesFromEnv } from "../packages/lowland/ci/store.ts";
import { PUBLISHED_CACHE } from "../packages/lowland/src/cli/cache.ts";
import { extract } from "../packages/lowland/src/cli/extract.ts";

let opened: CiStore | undefined;
function store() {
  const { env } = process;
  const cache = env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return (opened ??= ciStore(
    placesFromEnv(env.LOWLAND_BUILT || join(cache, "lowland/build"), {
      ...env,
      LOWLAND_CACHE: env.LOWLAND_CACHE ?? PUBLISHED_CACHE.href,
    }),
  ));
}

/** Builds an artifact, naming each step that has to run. */
export function build(artifact: Artifact): Promise<BuildResult> {
  return buildArtifact(artifact, {
    store: store(),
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
  await rm(path, { recursive: true, force: true });
  // lowland/build's published types leave out what only the CLI uses.
  await extract(result as Parameters<typeof extract>[0], path);
}

if (import.meta.main) {
  const [module, path, ...extra] = process.argv.slice(2);
  if (!module || !path || extra.length) throw new Error("usage: build.ts MODULE PATH");
  const { default: artifact } = await import(pathToFileURL(resolve(module)).href);
  await write(artifact, path);
}
