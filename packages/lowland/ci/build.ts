// SPDX-License-Identifier: MIT

// Builds many packages as one job: each shared step runs once, and one
// package failing doesn't stop the others.

import { createHash } from "node:crypto";
import { globSync } from "node:fs";
import { dirname } from "node:path";
import { type BuildEvent, type Built, type Executor, build } from "../src/build/build.ts";
import { machine_executor } from "../src/build/executor.ts";
import { Artifact, type Scratch, tree } from "../src/build/index.ts";
import type { Store } from "../src/build/store.ts";
import type { Hash } from "../src/build/tree.ts";
import * as pkgs from "../src/pkgs/index.ts";
import type { CiStore } from "./store.ts";
import { PROGRAMS } from "../test/suites/programs.ts";
import { built } from "../test/suites/suites.ts";
import { limiter } from "../src/build/limiter.ts";

export interface Target {
  readonly name: string;
  readonly artifact: Artifact;
}

/** A package with all its outputs, side by side so their files can't conflict. */
export function package_target(name: string, pkg: pkgs.lib.Package): Target {
  const entries: Record<string, Artifact> = { "/out": pkg };
  for (const [key, value] of Object.entries(pkg))
    if (value instanceof pkgs.lib.Package) entries[`/${key}`] = value;
  return { name, artifact: tree(entries) };
}

/** What the collection exports besides recipes. */
const HELPERS = new Set(["lib", "Package"]);

/** Every package in the collection. */
export function packages(): Target[] {
  return Object.entries(pkgs)
    .filter(([name]) => !HELPERS.has(name))
    .map(([name, recipe]) => package_target(name, (recipe as () => pkgs.lib.Package)()));
}

/**
 * The disks that this repository's tests boot: every artifact that a
 * disks.ts beside a package's tests exports.
 */
async function test_disks(): Promise<Target> {
  const root = new URL("../../../", import.meta.url);
  const disks: Record<string, Artifact> = {};
  for (const path of globSync("packages/*/{test,tests}/disks.ts", { cwd: root }).sort())
    for (const [name, value] of Object.entries(await import(new URL(path, root).href)))
      if (value instanceof Artifact) disks[`/${dirname(path)}/${name}`] = value;
  return { name: "test disks", artifact: tree(disks) };
}

/** Everything that CI builds once and keeps. */
export const all_targets = async () => [
  ...packages(),
  await test_disks(),
  // Each suite has its own build, with the helpers that make install leaves out.
  ...PROGRAMS.map((program) => ({ name: program + " suite", artifact: built(program) })),
];

/** Finds finished steps, and fails at one that isn't. */
const lookup: Executor = {
  identity: machine_executor.identity,
  async run(step) {
    throw new Error(`${step.label ?? step.argv[0]} is not cached`);
  },
};

/**
 * The hashes of the pinned downloads the targets are made from. Those a
 * lock file pins are only known once its source is in the store.
 */
export async function downloads(targets: readonly Target[], store: Store): Promise<Set<Hash>> {
  const hashes = new Set<Hash>();
  const seen = new Set<object>();
  const visit = async ({ source }: Artifact): Promise<void> => {
    if (seen.has(source)) return;
    seen.add(source);
    if (source.kind === "fetch") hashes.add(source.hash);
    if (source.kind === "union" || source.kind === "merge")
      await Promise.all(source.trees.map(visit));
    if (source.kind === "tree")
      await Promise.all(source.entries.map(([, artifact]) => visit(artifact)));
    if (source.kind === "select") await visit(source.tree);
    if (source.kind === "image") await visit(source.image);
    if (source.kind === "exec") await visit(source.root);
    if (source.kind === "derive") {
      await visit(source.file);
      const file = await build(source.file, { store, offline: true, executor: lookup }).catch(
        () => undefined,
      );
      if (file) await visit(source.make(await (await file.read()).text()));
    }
  };
  await Promise.all(targets.map(({ artifact }) => visit(artifact)));
  return hashes;
}

/** The images every package builds on, which Nix makes. */
export const SEEDS = ["busybox", "clang"] as const;
export type SeedName = (typeof SEEDS)[number];

/** Where a seed comes from, and its hash. */
export function seed_pin(name: SeedName): { url: URL; hash: Hash } {
  const { source } = pkgs.lib.seeds[name];
  if (source.kind !== "image" || source.image.source.kind !== "fetch")
    throw new Error(`the ${name} seed should be one pinned image`);
  return source.image.source;
}

/** The hashes of the seeds, which each run gets from elsewhere than the cache. */
export const seed_hashes = (): Hash[] => SEEDS.map((name) => seed_pin(name).hash);

/** Which of `count` shards builds a package. Adding a package moves no other. */
export const shard_of = (name: string, count: number) =>
  createHash("sha256").update(name).digest().readUInt32BE(0) % count;

class Cancelled extends Error {}

/**
 * Runs each step once across concurrent builds, at most `jobs` at a time.
 * A step that fails has failed for every build that needs it. One stopped
 * because its own build failed elsewhere starts again for the others.
 */
export function shared_executor(executor: Executor, jobs: number): Executor {
  const running = new Map<Hash, Promise<Built>>();
  const slot = limiter(jobs);
  return {
    identity: executor.identity,
    async run(step, context) {
      for (;;) {
        const other = running.get(step.key);
        if (!other) break;
        try {
          return await other;
        } catch (error) {
          context.signal.throwIfAborted();
          if (!(error instanceof Cancelled)) throw error;
        }
      }
      const run = slot(async () => {
        // Let running hold this step before anything here can remove it.
        await undefined;
        try {
          context.signal.throwIfAborted();
          return await executor.run(step, context);
        } catch (error) {
          if (!context.signal.aborted) throw error;
          running.delete(step.key);
          throw new Cancelled();
        }
      });
      running.set(step.key, run);
      return run;
    },
  };
}

export interface Outcome {
  readonly name: string;
  readonly error?: Error;
}

export interface BuildAllOptions {
  readonly store: CiStore;
  readonly scratch?: Scratch;
  readonly jobs?: number;
  readonly offline?: boolean;
  readonly executor?: Executor;
  readonly on_progress?: (event: BuildEvent) => void;
}

export async function build_all(
  targets: readonly Target[],
  { executor = machine_executor, jobs = 1, ...options }: BuildAllOptions,
): Promise<Outcome[]> {
  const shared = shared_executor(executor, jobs);
  return Promise.all(
    targets.map(async ({ name, artifact }) => {
      try {
        // The shared executor limits machines. Waiting steps cost nothing.
        await build(artifact, { ...options, executor: shared, jobs: 10_000 });
        return { name };
      } catch (error) {
        return { name, error: error instanceof Error ? error : new Error(String(error)) };
      }
    }),
  );
}

/** Looks every target up without building anything. An error is why one needs building. */
export const look_up = (targets: readonly Target[], store: CiStore): Promise<Outcome[]> =>
  build_all(targets, { store, offline: true, executor: lookup });
