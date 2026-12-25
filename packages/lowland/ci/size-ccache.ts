// SPDX-License-Identifier: MIT

// Builds one package with an empty compiler cache, then again with the cache
// that left, and compares the outputs. If they differ, builds once more with
// an empty cache, to tell a wrong hit from a build that always differs.
//
//   compare-ccache.ts PACKAGE FINISHED WORK

import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Built, type Executor, build } from "../src/build/build.ts";
import { machineExecutor } from "../src/build/executor.ts";
import type { Artifact } from "../src/build/index.ts";
import { decodeResult } from "../src/build/records.ts";
import { diskScratch, diskStore } from "../src/node/index.ts";
import * as pkgs from "../src/pkgs/index.ts";
import { ciStore } from "./store.ts";

const BOTH: string[] = [];
const [name, finished, work] = process.argv.slice(2) as [string, string, string];
const recipe = Object.values(pkgs)
  .filter((value) => typeof value === "function" && value !== pkgs.Package)
  .map((value) => (value as () => pkgs.lib.Package)())
  .find((pkg) => pkg.name === name);
if (!recipe) throw new Error(`no package ${name}`);

function cached(artifact: Artifact): Artifact {
  const { source } = artifact;
  if (source.kind === "exec") {
    if (!source.caches.length) throw new Error(`${name} has no cache`);
    return artifact;
  }
  if (source.kind === "select") return cached(source.tree);
  throw new Error(`${name} is a ${source.kind}`);
}
const step = cached(recipe.output);

// ccache 3.7 keeps counters in <directory>/<0-f>/stats, one on each line.
async function stats(directory: string) {
  const total = { hits: 0, misses: 0 };
  for (const name of "0123456789abcdef") {
    const text = await readFile(join(directory, name, "stats"), "utf8").catch(() => "");
    const counters = text.split("\n").map(Number);
    total.misses += counters[4] ?? 0;
    total.hits += (counters[8] ?? 0) + (counters[22] ?? 0);
  }
  return total;
}

async function size(directory: string): Promise<number> {
  let bytes = 0;
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) bytes += (await stat(join(entry.parentPath, entry.name))).size;
  return bytes;
}

let runs = 0;
async function run(scratch: string, compress: boolean) {
  const store = ciStore({ built: join(work, `built-${runs++}`), fetched: diskStore().directory.pathname, finished: [finished] });
  let hidden: string | undefined;
  let before: string | undefined;
  const executor: Executor = {
    identity: machineExecutor.identity,
    async run(it, context): Promise<Built> {
      if (it.key !== hidden) console.log(`also building ${it.label}`);
      return machineExecutor.run(
        it.key === hidden && compress ? { ...it, env: { ...it.env, CCACHE_COMPRESS: "1" } } : it,
        context,
      );
    },
  };
  await mkdir(scratch, { recursive: true });
  const directory = async () => (await readdir(scratch)).map((entry) => join(scratch, entry))[0];
  const start = (await directory()) ? await stats((await directory())!) : { hits: 0, misses: 0 };
  const started = performance.now();
  const result = await build(step, {
    store: {
      ...store,
      async getRef(key) {
        const ref = await store.getRef(key);
        if (key !== hidden) return ref;
        const blob = ref && (await store.get(ref));
        if (blob) {
          const { output } = decodeResult(new Uint8Array(await blob.arrayBuffer()));
          before = output.kind === "symlink" ? undefined : output.hash;
        }
        return undefined;
      },
    },
    executor,
    scratch: diskScratch(scratch),
    onStep(value, key) {
      if (value === step.source) hidden = key;
    },
  });
  const seconds = Math.round((performance.now() - started) / 1000);
  const end = await stats((await directory())!);
  const bytes = await size(scratch);
  const use = { hits: end.hits - start.hits, misses: end.misses - start.misses };
  console.log(`${name}: ${result.hash} in ${seconds} s, ${use.hits} hits, ${use.misses} misses`);
  return { hash: result.hash!, seconds, bytes, ...use };
}


const mb = (bytes: number) => (bytes / 1e6).toFixed(1);
// What actions/cache would save.
const packed = (scratch: string) =>
  execFileSync("sh", ["-c", `tar -C "$0" -c . | zstd -T0 -3 | wc -c`, scratch]).toString().trim();
const cells: unknown[] = [name];
const hashes = new Set<string>();
for (const compress of BOTH.includes(name) ? [false, true] : [false]) {
  const scratch = join(work, `scratch-${compress}`);
  const empty = await run(scratch, compress);
  hashes.add(empty.hash);
  cells.push(compress ? "compressed" : "plain", empty.misses, mb(empty.bytes), mb(Number(packed(scratch))), empty.seconds);
  if (!BOTH.includes(name)) break;
  const full = await run(scratch, compress);
  hashes.add(full.hash);
  cells.push(full.seconds, full.misses);
}
const line = `| ${[...cells, hashes.size].join(" | ")} |`;
console.log(line);
await writeFile(join(work, "result.md"), `${line}\n`);
