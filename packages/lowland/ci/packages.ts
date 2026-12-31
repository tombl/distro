#!/usr/bin/env node
// SPDX-License-Identifier: MIT

// Builds the package collection and the tests' disks in CI.
//
//   packages.ts plan              which shards have something to build
//   packages.ts build SHARD       build one shard's packages, with --push URL to share the results
//   packages.ts pin SEEDS         make these seed images the ones packages build on
//   packages.ts seed SEEDS        check seed images against their pins, and store them
//   packages.ts name-seeds SEEDS  give seed images their names in a release
//   packages.ts scratch LISTING   list LOWLAND_SCRATCH in a file, for LOWLAND_RESTORED
//
// SEEDS is what `nix build .#build-seed` made. Results are kept where `lowland
// build` keeps them, and come from the shared cache if they aren't there. Also:
//
//   LOWLAND_SCRATCH    compiler caches; without it, none are used
//   LOWLAND_RESTORED   files to drop from LOWLAND_SCRATCH if the build doesn't use them
//   LOWLAND_JOBS       build machines to run at once, 2 by default

import { openAsBlob } from "node:fs";
import { appendFile, readFile, rename, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import type { BuildEvent, Executor } from "../src/build/build.ts";
import { machine_executor } from "../src/build/executor.ts";
import { httpStore, overlayStore, s3Store } from "../src/build/index.ts";
import { platform } from "../src/build/platform.ts";
import { integrity } from "../src/build/value.ts";
import { PUBLISHED_CACHE } from "../src/cli/cache.ts";
import { diskScratch, diskStore } from "../src/node/index.ts";
import { SEEDS, all_targets, build_all, look_up, seed_pin, shard_of } from "./build.ts";
import { type ScratchFile, scratch_files, trim_scratch } from "./scratch.ts";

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

// Without the shared cache, every job would build every package. So, unlike
// `lowland build`, this fails if it can't be reached.
const store = () => overlayStore(diskStore(), httpStore(PUBLISHED_CACHE));

async function plan() {
  const targets = await all_targets();
  const outcomes = await look_up(targets, store());
  const missing = outcomes.filter(({ error }) => error);
  for (const { name, error } of missing) console.log(`${name}: ${error!.message}`);
  await summary(`${missing.length} of ${targets.length} packages need building.`);
  const shards = new Set(missing.map(({ name }) => shard_of(name, SHARDS)));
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

async function build_shard(shard: number, push: readonly string[]) {
  if (!Number.isInteger(shard) || shard < 0 || shard >= SHARDS)
    throw new Error(`a shard is a number below ${SHARDS}`);
  const scratch = env.LOWLAND_SCRATCH;

  const ran: { label: string; ms: number }[] = [];
  const executor: Executor = {
    identity: machine_executor.identity,
    async run(step, context) {
      const label = step.label ?? step.argv[0]!;
      const started = performance.now();
      console.log(`${label} started`);
      const built = await machine_executor.run(step, context);
      const ms = performance.now() - started;
      console.log(`${label} built in ${(ms / 1000).toFixed(1)} s`);
      ran.push({ label, ms });
      return built;
    },
  };
  const targets = (await all_targets()).filter(({ name }) => shard_of(name, SHARDS) === shard);
  const outcomes = await build_all(targets, {
    store: store(),
    push: push.map((url) => s3Store(url)),
    executor,
    jobs: Number(env.LOWLAND_JOBS || 2),
    scratch: scratch ? diskScratch(scratch) : undefined,
    on_progress: logger(),
  });

  if (scratch) {
    const restored: ScratchFile[] = env.LOWLAND_RESTORED
      ? JSON.parse(await readFile(env.LOWLAND_RESTORED, "utf8"))
      : [];
    const { files, bytes } = await trim_scratch(scratch, { limit: SCRATCH_LIMIT, restored });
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

/** The seeds in a directory, checked against the pinned ones. */
async function* pinned_seeds(directory: string) {
  for (const name of SEEDS) {
    const path = join(directory, `${name}.erofs`);
    const blob = await openAsBlob(path);
    const actual = await platform.sha256_blob(blob);
    const { hash, url } = seed_pin(name);
    if (actual !== hash)
      throw new Error(`${path} has hash ${actual}, but packages build on the ${name} seed ${hash}`);
    yield { path, blob, hash, url };
  }
}

async function seed(directory: string) {
  const store = diskStore();
  for await (const { blob, hash } of pinned_seeds(directory)) await store.put(blob, hash);
}

/** Gives the seeds the names that packages download them by from a release. */
async function name_seeds(directory: string) {
  for await (const { path, url } of pinned_seeds(directory))
    await rename(path, join(directory, basename(url.pathname)));
}

async function pin(directory: string) {
  const pins: Record<string, string> = {};
  for (const name of SEEDS)
    pins[name] = integrity(
      await platform.sha256_blob(await openAsBlob(join(directory, `${name}.erofs`))),
    );
  const file = new URL("../src/pkgs/lib/seed.json", import.meta.url);
  await writeFile(file, `${JSON.stringify(pins, null, 2)}\n`);
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { push: { type: "string", multiple: true, default: [] } },
});
const [command, argument, ...extra] = positionals;
if (command === "plan" && !argument) await plan();
else if (command === "build" && argument && !extra.length)
  await build_shard(Number(argument), values.push);
else if (command === "pin" && argument && !extra.length) await pin(argument);
else if (command === "seed" && argument && !extra.length) await seed(argument);
else if (command === "name-seeds" && argument && !extra.length) await name_seeds(argument);
else if (command === "scratch" && argument && !extra.length)
  await writeFile(argument, JSON.stringify(await scratch_files(required("LOWLAND_SCRATCH"))));
else {
  console.error(
    "usage: packages.ts plan | build SHARD [--push URL] | pin SEEDS | seed SEEDS | name-seeds SEEDS | scratch LISTING",
  );
  process.exitCode = 1;
}
