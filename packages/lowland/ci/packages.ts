#!/usr/bin/env node
// SPDX-License-Identifier: MIT

// Builds the package collection in CI.
//
//   packages.ts plan              which shards have something to build
//   packages.ts build SHARD       build one shard's packages
//   packages.ts collect           gather the shards' results and check them
//   packages.ts pin FILE [rust]   make a new seed image the one packages build on
//   packages.ts seed FILE [rust]  check a seed image against its pin, and store it
//   packages.ts scratch LISTING   list LOWLAND_SCRATCH in a file, for LOWLAND_RESTORED
//
// placesFromEnv() in store.ts lists where results come from. Also:
//
//   LOWLAND_BUILT      the store for new results
//   LOWLAND_OUT        build and collect write what this run must keep here
//   LOWLAND_SCRATCH    compiler caches; without it, none are used
//   LOWLAND_RESTORED   files to drop from LOWLAND_SCRATCH if the build doesn't use them
//   LOWLAND_SHARDS     a directory with the results of each shard, for collect
//   LOWLAND_JOBS       build machines to run at once, 2 by default

import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { BuildEvent, Executor } from "../src/build/build.ts";
import { machineExecutor } from "../src/build/executor.ts";
import { platform } from "../src/build/platform.ts";
import { integrity } from "../src/build/value.ts";
import { diskScratch, diskStore } from "../src/node/index.ts";
import {
  SEEDS,
  buildAll,
  downloads,
  lookUp,
  packages,
  seedHashes,
  seedPin,
  shardOf,
} from "./build.ts";
import { type ScratchFile, scratchFiles, trimScratch } from "./scratch.ts";
import {
  type CiStore,
  type Manifest,
  ciStore,
  exportResults,
  placesFromEnv,
  subdirectories,
} from "./store.ts";

/** Each has its own runner and its own compiler cache, so changing this empties them. */
const SHARDS = 8;

/** Bytes of compiler cache kept for each package. */
const SCRATCH_LIMIT = 64 * 1024 * 1024;

const env = process.env;

function required(name: string): string {
  const value = env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
}

async function output(name: string, value: string) {
  console.log(`${name}=${value}`);
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

async function summary(text: string) {
  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

/** Results found or made here that the published cache doesn't have. */
const unpublished = (store: CiStore) =>
  new Map(
    [...store.used].filter(([, use]) => !use.published).map(([key, use]) => [key, use.record]),
  );

async function plan() {
  const targets = packages();
  const outcomes = await lookUp(targets, ciStore(placesFromEnv(required("LOWLAND_BUILT"))));
  const missing = outcomes.filter(({ error }) => error);
  for (const { name, error } of missing) console.log(`${name}: ${error!.message}`);
  await summary(`${missing.length} of ${targets.length} packages need building.`);
  const shards = new Set(missing.map(({ name }) => shardOf(name, SHARDS)));
  await output("shards", JSON.stringify([...shards].sort((a, b) => a - b)));
}

/** Prefixes each line of a step's output with its name. */
function logger() {
  const partial = new Map<string, string>();
  return (event: BuildEvent) => {
    if (event.type !== "log") return;
    const text = (partial.get(event.key) ?? "") + Buffer.from(event.chunk).toString();
    const lines = text.split("\n");
    partial.set(event.key, lines.pop()!);
    for (const line of lines) console.log(`${event.label ?? "step"} | ${line}`);
  };
}

async function buildShard(shard: number) {
  if (!Number.isInteger(shard) || shard < 0 || shard >= SHARDS)
    throw new Error(`a shard is a number below ${SHARDS}`);
  const out = required("LOWLAND_OUT");
  const scratch = env.LOWLAND_SCRATCH;
  const store = ciStore(placesFromEnv(required("LOWLAND_BUILT")));

  const ran: { label: string; ms: number }[] = [];
  const executor: Executor = {
    identity: machineExecutor.identity,
    async run(step, context) {
      const label = step.label ?? step.argv[0]!;
      const started = performance.now();
      console.log(`${label} started`);
      const built = await machineExecutor.run(step, context);
      const ms = performance.now() - started;
      console.log(`${label} built in ${(ms / 1000).toFixed(1)} s`);
      ran.push({ label, ms });
      return built;
    },
  };
  const targets = packages().filter(({ name }) => shardOf(name, SHARDS) === shard);
  const outcomes = await buildAll(targets, {
    store,
    executor,
    jobs: Number(env.LOWLAND_JOBS || 2),
    scratch: scratch ? diskScratch(scratch) : undefined,
    onProgress: logger(),
  });

  // Keep what succeeded, so that fixing one package doesn't build the rest again.
  await exportResults(store, unpublished(store), out, {
    extra: await downloads(targets, store),
    leave: seedHashes(),
  });
  if (scratch) {
    const restored: ScratchFile[] = env.LOWLAND_RESTORED
      ? JSON.parse(await readFile(env.LOWLAND_RESTORED, "utf8"))
      : [];
    const { files, bytes } = await trimScratch(scratch, { limit: SCRATCH_LIMIT, restored });
    console.log(`keeping ${files} compiler cache files, ${(bytes / 1e6).toFixed(1)} MB`);
  }
  await summary(
    [
      `Shard ${shard}: ran ${ran.length} steps for ${targets.length} packages.`,
      "",
      "| Step | Seconds |",
      "| --- | ---: |",
      ...ran
        .sort((a, b) => b.ms - a.ms)
        .map(({ label, ms }) => `| ${label} | ${(ms / 1000).toFixed(1)} |`),
    ].join("\n"),
  );
  const errors = new Map(
    outcomes.flatMap(({ name, error }) => (error ? [[error.message, name]] : [])),
  );
  for (const [message, name] of errors) console.error(`${name} failed\n${message}`);
  if (errors.size) process.exitCode = 1;
}

async function collect() {
  const out = required("LOWLAND_OUT");
  const places = placesFromEnv(required("LOWLAND_BUILT"));
  const finished = [
    ...(env.LOWLAND_SHARDS ? await subdirectories(env.LOWLAND_SHARDS) : []),
    ...(places.finished ?? []),
  ];
  const store = ciStore({ ...places, finished });
  const targets = packages();
  const outcomes = await lookUp(targets, store);
  const missing = outcomes.filter(({ error }) => error);
  for (const { name, error } of missing) console.log(`${name}: ${error!.message}`);
  if (missing.length)
    console.log(
      "If every shard succeeded, something these packages need came out differently in two shards.",
    );

  // A shard's archives have no result to find them by, so take them all.
  const archives = await downloads(targets, store);
  for (const directory of finished.map((path) => diskStore(path)))
    for (const hash of archives) {
      const blob = await directory.get(hash);
      if (blob) await store.put(blob, hash);
    }
  const results = unpublished(store);
  await exportResults(store, results, out, { extra: archives, leave: seedHashes() });

  const manifest: Manifest = {
    commit: env.GITHUB_SHA ?? "",
    results: Object.fromEntries([...store.used].map(([key, { record }]) => [key, record]).sort()),
    downloads: [...archives].sort(),
  };
  await writeFile(join(dirname(out), "manifest.json"), JSON.stringify(manifest));
  const digest = createHash("sha256")
    .update(JSON.stringify([...results].sort()))
    .digest("hex");
  await output("digest", digest.slice(0, 16));
  await output("results", String(results.size));
  await output("complete", String(missing.length === 0));
  await summary(
    `${targets.length - missing.length} of ${targets.length} packages are ready. ` +
      `${results.size} of ${store.used.size} results are not in the published cache.`,
  );
}

type SeedName = keyof typeof SEEDS;

async function seed(path: string, name: SeedName) {
  const blob = await openAsBlob(path);
  const actual = await platform.sha256Blob(blob);
  const { hash, url } = seedPin(name);
  if (actual !== hash)
    throw new Error(`${path} has hash ${actual}, but packages build on the ${name} seed ${hash}`);
  if (env.LOWLAND_FETCHED) await diskStore(env.LOWLAND_FETCHED).put(blob, hash);
  await output("hash", hash);
  await output("url", url.href);
}

async function pin(path: string, name: SeedName) {
  const hash = await platform.sha256Blob(await openAsBlob(path));
  const file = new URL(`../src/pkgs/lib/${SEEDS[name].pin}`, import.meta.url);
  await writeFile(file, `${JSON.stringify({ integrity: integrity(hash) }, null, 2)}\n`);
  console.log(`packages build on the ${name} seed ${hash}`);
}

const { positionals } = parseArgs({ allowPositionals: true });
const [command, argument, ...extra] = positionals;
const [seedName = "build"] = extra;
const named = extra.length < 2 && seedName in SEEDS ? (seedName as SeedName) : undefined;
if (command === "plan" && !argument) await plan();
else if (command === "build" && argument && !extra.length) await buildShard(Number(argument));
else if (command === "collect" && !argument) await collect();
else if (command === "pin" && argument && named) await pin(argument, named);
else if (command === "seed" && argument && named) await seed(argument, named);
else if (command === "scratch" && argument && !extra.length)
  await writeFile(argument, JSON.stringify(await scratchFiles(required("LOWLAND_SCRATCH"))));
else {
  console.error(
    "usage: packages.ts plan | build SHARD | collect | pin FILE [rust] | seed FILE [rust] | scratch LISTING",
  );
  process.exitCode = 1;
}
