// SPDX-License-Identifier: MIT

// Builds one package with an empty compiler cache, then again with the cache
// that left, and compares the outputs. If they differ, builds once more with
// an empty cache, to tell a wrong hit from a build that always differs.
//
//   compare-ccache.ts PACKAGE FINISHED WORK

import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Built, type Executor, build } from "../src/build/build.ts";
import { machineExecutor } from "../src/build/executor.ts";
import type { Artifact } from "../src/build/index.ts";
import type { Store } from "../src/build/index.ts";
import { decodeResult } from "../src/build/records.ts";
import { decodeTree } from "../src/build/tree.ts";
import { diskScratch, diskStore } from "../src/node/index.ts";
import * as pkgs from "../src/pkgs/index.ts";
import { ciStore } from "./store.ts";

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

async function files(store: Store, hash: string, prefix = ""): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const blob = (await store.get(hash))!;
  for (const entry of decodeTree(new Uint8Array(await blob.arrayBuffer()))) {
    const path = `${prefix}/${entry.name}`;
    if (entry.kind === "dir") for (const [k, v] of await files(store, entry.hash, path)) out.set(k, v);
    else out.set(path, entry.kind === "file" ? `${entry.mode} ${entry.hash}` : entry.target);
  }
  return out;
}

let runs = 0;
async function run(scratch: string) {
  const store = ciStore({ built: join(work, `built-${runs++}`), fetched: diskStore().directory.pathname, finished: [finished] });
  let hidden: string | undefined;
  let before: string | undefined;
  const executor: Executor = {
    identity: machineExecutor.identity,
    async run(it, context): Promise<Built> {
      if (it.key !== hidden) console.log(`also building ${it.label}`);
      return machineExecutor.run(it, context);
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
  const use = { hits: end.hits - start.hits, misses: end.misses - start.misses };
  console.log(`${name}: ${result.hash} in ${seconds} s, ${use.hits} hits, ${use.misses} misses`);
  return { hash: result.hash!, before, seconds, ...use, files: await files(store, result.hash!) };
}

type Run = Awaited<ReturnType<typeof run>>;
const differ = (a: Run, b: Run) =>
  [...new Set([...a.files.keys(), ...b.files.keys()])].filter((path) => a.files.get(path) !== b.files.get(path));

const empty = await run(join(work, "scratch-1"));
const full = await run(join(work, "scratch-1"));
let verdict = "same";
let detail = "";
if (empty.hash !== full.hash) {
  const again = await run(join(work, "scratch-2"));
  const wrong = differ(empty, full);
  const loose = differ(empty, again);
  verdict = wrong.every((path) => loose.includes(path)) ? "never the same" : "WRONG HIT";
  detail = `with the cache: ${wrong.join(" ")}; two empty builds: ${loose.join(" ")}`;
}
const line = `| ${name} | ${verdict} | ${empty.seconds} | ${full.seconds} | ${empty.misses} | ${full.hits} | ${full.misses} | ${empty.before === empty.hash ? "same" : empty.before === undefined ? "?" : "differs"} | ${detail} |`;
console.log(line);
await writeFile(join(work, "result.md"), `${line}\n`);
if (process.env.GITHUB_STEP_SUMMARY)
  await appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    `| Package | Outputs | Empty, s | Full, s | Misses, empty | Hits, full | Misses, full | As in CI before | |\n| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |\n${line}\n`,
  );
if (verdict === "WRONG HIT") process.exitCode = 1;
