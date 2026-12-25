// SPDX-License-Identifier: MIT

// Builds packages from their recipes: `node scripts/build-packages.ts [name...]`,
// or all of them without a name. Shows each step, and writes its output to
// .cache/packages/logs. With `--out directory`, it writes an EROFS image of each
// package there. `--shard 2/6` builds the second of six parts of the packages.
// `--prune` also deletes from .cache what these packages don't use.

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type ImageDirectory, writeImage } from "../packages/lowland/src/erofs.ts";
import { tree } from "../packages/lowland/src/build/index.ts";
import * as recipes from "../packages/lowland/src/pkgs/index.ts";
import { build_packages, JOBS, prune_store } from "./packages.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    prune: { type: "boolean" },
    shard: { type: "string", default: "1/1" },
  },
});
const all = Object.values(recipes).map((recipe) => recipe());
const unknown = positionals.filter((name) => !all.some((made) => made.name === name));
if (unknown.length) throw new Error(`no such package: ${unknown.join(", ")}`);
const [shard, shards] = values.shard.split("/").map(Number) as [number, number];
const chosen = all
  .filter(({ name }) => !positionals.length || positionals.includes(name))
  .filter((_, index) => index % shards === shard - 1);

const start = performance.now();
const started = new Map<string, number>();
const seconds = (since: number) => `${Math.round((performance.now() - since) / 1000)} s`;
console.log(`${chosen.length} packages, ${JOBS} steps at a time`);
const built = await build_packages(
  tree(Object.fromEntries(chosen.map(({ name, files }) => [`/${name}`, files]))),
  (event) => {
    if (event.type === "start") started.set(event.label, performance.now());
    if (event.type === "done" && !event.cached)
      console.log(`[${seconds(start)}] ${event.label} took ${seconds(started.get(event.label)!)}`);
  },
);
if (values.out !== undefined) {
  await mkdir(values.out, { recursive: true });
  for (const [name, files] of (built as ImageDirectory).entries) {
    const image = writeImage(files as ImageDirectory);
    await writeFile(join(values.out, `${name}.erofs`), image.stream());
  }
}
if (values.prune) await prune_store();
console.log(`done in ${seconds(start)}`);
