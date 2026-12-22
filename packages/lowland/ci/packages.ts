#!/usr/bin/env node
// SPDX-License-Identifier: MIT

// Builds every package, taking what it can from the published build cache.
//
//   packages.ts STORE CACHE_URL OUT
//
// STORE is a directory for new results. OUT gets `objects` and `refs`, lists
// of the files in STORE that the cache lacks, and `manifest.json`, which names
// everything this build used, for gc.ts.

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Artifact, build, httpStore, overlayStore, tree } from "../src/build/index.ts";
import type { Store } from "../src/build/store.ts";
import type { Hash } from "../src/build/tree.ts";
import { optionalStore } from "../src/cli/cache.ts";
import { progress } from "../src/cli/progress.ts";
import { diskScratch } from "../src/node/disk-scratch.ts";
import { diskStore } from "../src/node/disk-store.ts";
import * as pkgs from "../src/pkgs/index.ts";
import { closure } from "./closure.ts";

/** What a run on main used, which keeps it in the published cache. */
export interface Manifest {
  readonly commit: string;
  /** Each step's result, by the step's key. */
  readonly results: Readonly<Record<string, Hash>>;
  /** Downloaded files, such as source archives. */
  readonly downloads: readonly Hash[];
}

/** Every package with all its outputs, side by side so their files can't conflict. */
export function collection(): Artifact {
  const { lib, ...recipes } = pkgs;
  const entries: Record<string, Artifact> = {};
  for (const [name, recipe] of Object.entries(recipes)) {
    const pkg: pkgs.lib.Package = recipe();
    entries[`/${name}/out`] = pkg;
    for (const [output, value] of Object.entries(pkg))
      if (value instanceof lib.Package) entries[`/${name}/${output}`] = value;
  }
  return tree(entries);
}

/** The hashes of the pinned files an artifact is made from. */
export function downloads(artifact: Artifact): Hash[] {
  const hashes = new Set<Hash>();
  const seen = new Set<object>();
  const visit = ({ source }: Artifact) => {
    if (seen.has(source)) return;
    seen.add(source);
    if (source.kind === "fetch") hashes.add(source.hash);
    if (source.kind === "union" || source.kind === "merge") source.trees.forEach(visit);
    if (source.kind === "tree") source.entries.forEach(([, child]) => visit(child));
    if (source.kind === "select") visit(source.tree);
    if (source.kind === "image") visit(source.image);
    if (source.kind === "exec") visit(source.root);
  };
  visit(artifact);
  return [...hashes].sort();
}

/** Wraps a store to note each step result read from it or written to it. */
export function recording(store: Store) {
  const results = new Map<Hash, Hash>();
  const note = async (key: Hash, record: Hash | undefined) => {
    const blob = record && (await store.get(record));
    // The other records only say where a tree's files are, and are made again
    // whenever the tree is.
    if (blob && (await blob.slice(0, 4).text()) === "LWR1") results.set(key, record);
    return record;
  };
  const wrapped: Store = {
    ...store,
    getRef: async (key, signal) => note(key, await store.getRef(key, signal)),
    async putRef(key, record) {
      await store.putRef(key, record);
      await note(key, record);
    },
  };
  return { store: wrapped, results };
}

/** Builds `target` and lists what the cache lacks and what the build used. */
export async function buildFor(
  target: Artifact,
  directory: string,
  cache: Store,
  options: Omit<Parameters<typeof build>[1], "store"> = {},
) {
  const local = diskStore(directory);
  const { store, results } = recording(overlayStore(local, cache));
  await build(target, { ...options, store });
  const made: [Hash, Hash][] = [];
  for (const entry of results) if ((await local.getRef(entry[0])) === entry[1]) made.push(entry);
  const pins = downloads(target);
  const objects = await closure(
    made.map(([, record]) => record),
    (hash) => store.get(hash),
  );
  for (const hash of pins) if (await local.get(hash)) objects.add(hash);
  return {
    refs: made.map(([key]) => key).sort(),
    objects: [...objects].sort(),
    results: Object.fromEntries([...results].sort()),
    downloads: pins,
  };
}

if (import.meta.main) {
  const [directory, cache, out] = process.argv.slice(2);
  if (!directory || !cache || !out) {
    console.error("usage: packages.ts STORE CACHE_URL OUT");
    process.exit(1);
  }
  const target = collection();
  const monitor = progress({ plain: true }, target);
  const { refs, objects, ...used } = await buildFor(
    target,
    directory,
    optionalStore(httpStore(cache), (error) =>
      console.log(`::notice::Building without the published cache: ${error}`),
    ),
    { scratch: diskScratch(join(directory, "scratch")), ...monitor },
  );
  monitor.close();
  const manifest: Manifest = { commit: process.env.GITHUB_SHA ?? "", ...used };
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "refs"), refs.map((name) => `${name}\n`).join(""));
  await writeFile(join(out, "objects"), objects.map((name) => `${name}\n`).join(""));
  await writeFile(join(out, "manifest.json"), JSON.stringify(manifest));
  const total = Object.keys(used.results).length;
  console.log(`${total - refs.length} of ${total} results came from the published cache`);
}
