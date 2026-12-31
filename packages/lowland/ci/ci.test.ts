// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Executor } from "../src/build/build.ts";
import { machine_executor } from "../src/build/executor.ts";
import {
  type Artifact,
  exec,
  fetch,
  file,
  integrity,
  memoryStore,
  select,
  tree,
} from "../src/build/index.ts";
import { closures } from "../src/build/closure.ts";
import { disk } from "../src/build/materialize.ts";
import { derive } from "../src/build/value.ts";
import { packTree } from "../src/erofs/index.ts";
import { diskStore } from "../src/node/index.ts";
import { type Target, build_all, downloads, packages, seed_hashes, shard_of } from "./build.ts";
import { scratch_files, trim_scratch } from "./scratch.ts";
import { ci_store, export_results } from "./store.ts";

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

/** Two libraries, and an application using one of them. */
function collection({ zlib = "1", lua = "1", app = "1" } = {}): Target[] {
  const z = step("zlib", zlib);
  return [
    { name: "zlib", artifact: tree({ "/out": z }) },
    { name: "lua", artifact: tree({ "/out": step("lua", lua) }) },
    { name: "app", artifact: tree({ "/out": step("app", app, { "/zlib": z }) }) },
  ];
}

test("a pull request builds and keeps only what it changes from main", async (t) => {
  const directory = await temporary(t);
  const remote = join(directory, "remote");
  await mkdir(remote);
  let runs = 0;
  /** One run on a fresh runner. `finished` is a pull request's own cache. */
  const run = async (targets: Target[], finished: string[] = []) => {
    const work = join(directory, `run-${runs++}`);
    const ran: string[] = [];
    const store = ci_store({
      built: join(work, "built"),
      fetched: join(work, "fetched"),
      finished,
      cache: remote,
    });
    const outcomes = await build_all(targets, { store, executor: fake(ran) });
    assert.deepEqual(
      outcomes.filter(({ error }) => error),
      [],
    );
    const own = [...store.used].filter(([, use]) => !use.published);
    const out = join(work, "out");
    await export_results(store, new Map(own.map(([key, use]) => [key, use.record])), out);
    return { ran: ran.sort(), out, refs: await readdir(join(out, "refs")) };
  };
  const publish = (out: string) => cp(out, remote, { recursive: true, force: false });

  const main = await run(collection());
  assert.deepEqual(main.ran, ["app", "lua", "zlib"]);
  assert.equal(main.refs.length, 6, "each step, and the pack it left");
  await publish(main.out);
  const unchanged = await run(collection());
  assert.deepEqual([unchanged.ran, unchanged.refs], [[], []]);

  const first = await run(collection({ zlib: "2" }));
  assert.deepEqual(first.ran, ["app", "zlib"]);
  // It works without main's results, which may drop what main stops using.
  const alone = diskStore(first.out);
  const records = await Promise.all(first.refs.map((key) => alone.getRef(key)));
  for (const needed of await Promise.all((records as string[]).map(closures(alone.get))))
    for (const hash of needed) assert.ok(await alone.get(hash), hash);

  const second = await run(collection({ zlib: "2", app: "2" }), [first.out]);
  assert.deepEqual(second.ran, ["app"]);
  assert.equal(second.refs.length, 3, "zlib, and the new app and its pack");
  assert.deepEqual((await run(collection({ zlib: "2", app: "2" }), [second.out])).ran, []);

  // Once main has the same change, the pull request has nothing left to keep.
  await publish(second.out);
  const merged = await run(collection({ zlib: "2", app: "2" }), [second.out]);
  assert.deepEqual([merged.ran, merged.refs], [[], []]);
});

test("a result that lost any of its objects counts as not built", async (t) => {
  const directory = await temporary(t);
  const targets = collection().slice(0, 1);
  const run = async () => {
    const ran: string[] = [];
    const store = ci_store({ built: directory, fetched: directory });
    const outcomes = await build_all(targets, { store, executor: fake(ran) });
    assert.deepEqual(outcomes, [{ name: "zlib" }]);
    return { store, ran };
  };
  const { store } = await run();
  const records = [...store.used.values()].map(({ record }) => record);
  const needed = await Promise.all(records.map(closures(store.get)));
  const objects = new Set(needed.flatMap((hashes) => [...hashes]));
  assert.ok(objects.size >= 5);
  for (const hash of objects) {
    assert.deepEqual((await run()).ran, []);
    await rm(join(directory, "objects", hash));
    // Nothing here reads the result. The next one to do so may be a job that can't build it.
    assert.deepEqual((await run()).ran, ["zlib"], hash);
  }
});

test("a run passes on the archives of the run it continues, but not main's", async (t) => {
  const directory = await temporary(t);
  const remote = diskStore(join(directory, "remote"));
  const cancelled = diskStore(join(directory, "cancelled"));
  const published = await remote.put(new Blob(["published"]));
  const archive = await cancelled.put(new Blob(["archive"]));
  const store = ci_store({
    built: join(directory, "built"),
    fetched: join(directory, "fetched"),
    finished: [join(directory, "cancelled")],
    cache: join(directory, "remote"),
  });
  assert.ok((await store.get(published)) && (await store.get(archive)));
  const out = join(directory, "out");
  await export_results(store, new Map(), out, { extra: [published, archive] });
  assert.deepEqual(await readdir(join(out, "objects")), [archive]);
});

test("a damaged download is fetched again, wherever it was kept", async (t) => {
  const directory = await temporary(t);
  const finished = join(directory, "finished");
  const url = new URL(`file://${join(directory, "source")}`);
  await writeFile(url, "whole");
  const hash = await memoryStore().put(new Blob(["whole"]));
  await mkdir(join(finished, "objects"), { recursive: true });
  await writeFile(join(finished, "objects", hash), "cut");
  const store = ci_store({ built: directory, fetched: directory, finished: [finished] });
  const targets = [{ name: "source", artifact: fetch(url, integrity(hash)) }];
  assert.deepEqual(await build_all(targets, { store }), [{ name: "source" }]);
  assert.equal(await (await store.get(hash))!.text(), "whole");
});

test("a shared step runs once, and a failure stops only the packages that need it", async (t) => {
  const directory = await temporary(t);
  const store = ci_store({ built: directory, fetched: directory });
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

test("the downloads a lock file pins are known once it is in the store", async (t) => {
  const store = ci_store({ built: await temporary(t), fetched: await temporary(t) });
  const hash = "a".repeat(64);
  const source = step("source", "1");
  const crates = derive(select(source, "/share/source"), () =>
    fetch("https://example.com/crate", integrity(hash)),
  );
  const targets = [{ name: "app", artifact: tree({ "/crate": crates }) }];
  const executor = { ...fake([]), identity: machine_executor.identity };
  assert.deepEqual([...(await downloads(targets, store))], []);
  await build_all([{ name: "source", artifact: source }], { store, executor });
  assert.deepEqual([...(await downloads(targets, store))], [hash]);
});

test("the package collection can be planned", async () => {
  const targets = packages();
  const names = targets.map(({ name }) => name);
  assert.ok(names.includes("zlib") && names.includes("sqlite3") && !names.includes("lib"));
  const archives = await downloads(targets, memoryStore());
  for (const hash of seed_hashes()) assert.ok(archives.has(hash));
  assert.ok(archives.size > 5);
  for (const name of names) assert.ok(shard_of(name, 8) >= 0 && shard_of(name, 8) < 8);
});
