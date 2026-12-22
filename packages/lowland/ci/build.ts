// SPDX-License-Identifier: MIT

// Builds many packages as one job: each shared step runs once, and one
// package failing doesn't stop the others.

import { createHash } from "node:crypto";
import { type BuildEvent, type Built, type Executor, build } from "../src/build/build.ts";
import { machineExecutor } from "../src/build/executor.ts";
import { type Artifact, type Scratch, tree } from "../src/build/index.ts";
import type { Store } from "../src/build/store.ts";
import type { Hash } from "../src/build/tree.ts";
import * as pkgs from "../src/pkgs/index.ts";
import type { CiStore } from "./store.ts";
import { limiter } from "./store.ts";

export interface Target {
  readonly name: string;
  readonly artifact: Artifact;
}

/** A package with all its outputs, side by side so their files can't conflict. */
export function packageTarget(name: string, pkg: pkgs.lib.Package): Target {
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
    .map(([name, recipe]) => packageTarget(name, (recipe as () => pkgs.lib.Package)()));
}

/** Finds finished steps, and fails at one that isn't. */
const lookup: Executor = {
  identity: machineExecutor.identity,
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
export const SEEDS = {
  build: { artifact: pkgs.lib.seed, pin: "seed.json" },
  rust: { artifact: pkgs.lib.rustSeed, pin: "rust-seed.json" },
} as const;

/** Where a seed comes from, and its hash. */
export function seedPin(name: keyof typeof SEEDS = "build"): { url: URL; hash: Hash } {
  const { source } = SEEDS[name].artifact;
  if (source.kind !== "image" || source.image.source.kind !== "fetch")
    throw new Error(`the ${name} seed should be one pinned image`);
  return source.image.source;
}

/** The hashes of the seeds, which each run gets from elsewhere than the cache. */
export const seedHashes = (): Hash[] => [seedPin("build").hash, seedPin("rust").hash];

/** Which of `count` shards builds a package. Adding a package moves no other. */
export const shardOf = (name: string, count: number) =>
  createHash("sha256").update(name).digest().readUInt32BE(0) % count;

class Cancelled extends Error {}

/**
 * Runs each step once across concurrent builds, at most `jobs` at a time.
 * A step that fails has failed for every build that needs it. One stopped
 * because its own build failed elsewhere starts again for the others.
 */
export function sharedExecutor(executor: Executor, jobs: number): Executor {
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
  readonly onProgress?: (event: BuildEvent) => void;
}

export async function buildAll(
  targets: readonly Target[],
  { executor = machineExecutor, jobs = 1, ...options }: BuildAllOptions,
): Promise<Outcome[]> {
  const shared = sharedExecutor(executor, jobs);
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
export const lookUp = (targets: readonly Target[], store: CiStore): Promise<Outcome[]> =>
  buildAll(targets, { store, offline: true, executor: lookup });
