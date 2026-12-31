// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Executor } from "../src/build/build.ts";
import { type Artifact, exec, file, memoryStore, tree } from "../src/build/index.ts";
import { disk } from "../src/build/materialize.ts";
import { packTree } from "../src/erofs/index.ts";
import { build_all, packages, shard_of } from "./build.ts";
import { scratch_files, trim_scratch } from "./scratch.ts";

async function temporary(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "lowland-ci-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** Reads all of a step's root, as a machine would, and makes a tree named after the step. */
function fake(ran: string[], fail: ReadonlySet<string> = new Set()): Executor {
  return {
    identity: "fake/1",
    async run(step, { store, trees, ingest }) {
      await disk(step.root, store, trees);
      ran.push(step.label!);
      if (fail.has(step.label!)) throw new Error(`${step.label} is broken`);
      const data = new TextEncoder().encode(`${step.label} ${step.root.hash}`);
      const result = { type: "file", data, mode: 0o644 } as const;
      return ingest(
        packTree({
          type: "directory",
          entries: { share: { type: "directory", entries: { [step.label!]: result } } },
        }),
      );
    },
  };
}

const step = (label: string, source: string, deps: Record<string, Artifact> = {}) =>
  exec({ label, root: tree({ "/source": file(source), ...deps }), argv: ["make", label] });

test("a shared step runs once, and a failure stops only the packages that need it", async () => {
  const store = memoryStore();
  const shared = step("shared", "1");
  const needs = (name: string, dep: Artifact) => ({
    name,
    artifact: tree({ "/out": step(name, "1", { "/dep": dep }) }),
  });
  const broken = step("broken", "1");
  // "both" is cancelled by the broken step while others wait for the shared one.
  const both = { name: "both", artifact: tree({ "/a": broken, "/b": shared }) };
  const targets = [both, needs("one", shared), needs("two", shared), needs("three", broken)];
  const ran: string[] = [];
  const outcomes = await build_all(targets, {
    store,
    executor: fake(ran, new Set(["broken"])),
    jobs: 2,
  });
  assert.deepEqual(
    outcomes.map(({ name, error }) => [name, error?.message]),
    [
      ["both", "broken is broken"],
      ["one", undefined],
      ["two", undefined],
      ["three", "broken is broken"],
    ],
  );
  assert.equal(ran.filter((label) => label === "broken").length, 1);
  assert.deepEqual([...new Set(ran)].sort(), ["broken", "one", "shared", "two"]);
});

test("compiler caches keep what a build used, up to a limit for each package", async (t) => {
  const directory = await temporary(t);
  const write = async (path: string, size: number, time: number) => {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), "x".repeat(size));
    await utimes(join(directory, path), time, time);
  };
  await write("zlib/0/old.o", 60, 100);
  await write("zlib/1/new.o", 60, 200);
  await write("lua/0/small.o", 10, 50);
  assert.deepEqual(await trim_scratch(directory, { limit: 100 }), { files: 2, bytes: 70 });
  const paths = async () => (await scratch_files(directory)).map(({ path }) => path).sort();
  assert.deepEqual(await paths(), ["lua/0/small.o", "zlib/1/new.o"]);

  const restored = await scratch_files(directory);
  await write("zlib/1/new.o", 60, 300);
  await write("app/0/app.o", 5, 300);
  assert.deepEqual(await trim_scratch(directory, { limit: 100, restored }), {
    files: 2,
    bytes: 65,
  });
  assert.deepEqual(await paths(), ["app/0/app.o", "zlib/1/new.o"]);
});

test("the package collection can be planned", async () => {
  const targets = packages();
  const names = targets.map(({ name }) => name);
  assert.ok(names.includes("zlib") && names.includes("sqlite3") && !names.includes("lib"));
  for (const name of names) assert.ok(shard_of(name, 8) >= 0 && shard_of(name, 8) < 8);
});
