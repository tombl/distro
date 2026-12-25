// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Executor } from "../src/build/build.ts";
import { machineExecutor } from "../src/build/executor.ts";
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
import { disk } from "../src/build/materialize.ts";
import { derive } from "../src/build/value.ts";
import { packTree } from "../src/erofs/index.ts";
import { diskStore } from "../src/node/index.ts";
import { type Target, buildAll, downloads, packages, seedHashes, shardOf } from "./build.ts";
import { garbage } from "./gc.ts";
import { scratchFiles, trimScratch } from "./scratch.ts";
import { type Manifest, ciStore, closure, exportResults } from "./store.ts";

async function temporary(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "lowland-ci-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** Serves a directory as the published cache, until `broken` has a status to answer with. */
async function serve(t: TestContext, directory: string) {
  const { createReadStream } = await import("node:fs");
  const broken = { status: 0, path: "" };
  const server = createServer((request, response) => {
    if (broken.status && request.url!.includes(broken.path)) {
      response.writeHead(broken.status).end();
      return;
    }
    createReadStream(join(directory, request.url!))
      .on("error", () => response.writeHead(404).end())
      .pipe(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { url: `http://127.0.0.1:${address.port}/`, broken };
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

for (const place of ["a server", "a directory"])
  test(`main publishes to ${place}, and a pull request builds and keeps only what it changes`, async (t) => {
    const directory = await temporary(t);
    const remote = join(directory, "remote");
    await mkdir(remote);
    const cache = place === "a server" ? (await serve(t, remote)).url : remote;
    let runs = 0;
    /** One run on a fresh runner. `finished` is a pull request's own cache. */
    const run = async (targets: Target[], finished: string[] = []) => {
      const work = join(directory, `run-${runs++}`);
      const ran: string[] = [];
      const store = ciStore({
        built: join(work, "built"),
        fetched: join(work, "fetched"),
        finished,
        cache,
      });
      const outcomes = await buildAll(targets, { store, executor: fake(ran) });
      assert.deepEqual(
        outcomes.filter(({ error }) => error),
        [],
      );
      const own = [...store.used].filter(([, use]) => !use.published);
      const out = join(work, "out");
      await exportResults(store, new Map(own.map(([key, use]) => [key, use.record])), out);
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
    // It works without the published cache, which may drop what main stops using.
    const alone = diskStore(first.out);
    const records = await Promise.all(first.refs.map((key) => alone.getRef(key)));
    for (const hash of await closure(records as string[], (hash) => alone.get(hash)))
      assert.ok(await alone.get(hash), hash);

    const second = await run(collection({ zlib: "2", app: "2" }), [first.out]);
    assert.deepEqual(second.ran, ["app"]);
    assert.equal(second.refs.length, 3, "zlib, and the new app and its pack");
    assert.deepEqual((await run(collection({ zlib: "2", app: "2" }), [second.out])).ran, []);

    // Once main has the same change, the pull request has nothing left to keep.
    await publish(second.out);
    const merged = await run(collection({ zlib: "2", app: "2" }), [second.out]);
    assert.deepEqual([merged.ran, merged.refs], [[], []]);
  });

test("a run passes on the archives of the run it continues, but not published ones", async (t) => {
  const directory = await temporary(t);
  const remote = diskStore(join(directory, "remote"));
  const cancelled = diskStore(join(directory, "cancelled"));
  const published = await remote.put(new Blob(["published"]));
  const archive = await cancelled.put(new Blob(["archive"]));
  const store = ciStore({
    built: join(directory, "built"),
    fetched: join(directory, "fetched"),
    finished: [join(directory, "cancelled")],
    cache: (await serve(t, join(directory, "remote"))).url,
  });
  assert.ok((await store.get(published)) && (await store.get(archive)));
  const out = join(directory, "out");
  await exportResults(store, new Map(), out, { extra: [published, archive] });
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
  const store = ciStore({ built: directory, fetched: directory, finished: [finished] });
  const targets = [{ name: "source", artifact: fetch(url, integrity(hash)) }];
  assert.deepEqual(await buildAll(targets, { store }), [{ name: "source" }]);
  assert.equal(await (await store.get(hash))!.text(), "whole");
});

test("a shared step runs once, and a failure stops only the packages that need it", async (t) => {
  const directory = await temporary(t);
  const store = ciStore({ built: directory, fetched: directory });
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
  const outcomes = await buildAll(targets, {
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

test("losing the published cache partway costs a rebuild, not the build", async (t) => {
  const directory = await temporary(t);
  const remote = join(directory, "remote");
  await buildAll(collection(), {
    store: ciStore({ built: remote, fetched: remote }),
    executor: fake([]),
  });
  const { url: cache, broken } = await serve(t, remote);
  // Refs still answer, so the build starts out trusting results it can't read.
  Object.assign(broken, { status: 500, path: "objects" });
  const warn = t.mock.method(console, "warn", () => {});
  const ran: string[] = [];
  const built = join(directory, "built");
  const store = ciStore({ built, fetched: built, cache });
  const outcomes = await buildAll(collection(), { store, executor: fake(ran) });
  assert.deepEqual(
    outcomes.filter(({ error }) => error),
    [],
  );
  assert.deepEqual(ran.sort(), ["app", "lua", "zlib"]);
  assert.equal(warn.mock.callCount(), 1);
});

test("collecting garbage keeps recent runs and releases, and drops objects a collection after their refs", async (t) => {
  const remote = await temporary(t);
  const { url, broken } = await serve(t, remote);
  await mkdir(join(remote, "manifests"));
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const times = new Map<string, number>();
  const main = async (commit: string, age: number, targets: Target[]) => {
    const built = await temporary(t);
    const store = ciStore({ built, fetched: built, cache: url });
    await buildAll(targets, { store, executor: fake([]) });
    const own = [...store.used].filter(([, use]) => !use.published);
    const out = join(built, "out");
    await exportResults(store, new Map(own.map(([key, use]) => [key, use.record])), out);
    for (const kind of ["objects", "refs"])
      await cp(join(out, kind), join(remote, kind), { recursive: true });
    const results = Object.fromEntries([...store.used].map(([key, { record }]) => [key, record]));
    const manifest: Manifest = { commit, results, downloads: [] };
    await writeFile(join(remote, "manifests", `${commit}.json`), JSON.stringify(manifest));
    times.set(`${commit}.json`, now - age * day);
  };
  const list = async (kind: string) =>
    (await readdir(join(remote, kind))).map((name) => ({ name, time: times.get(name) ?? 0 }));
  const collect = async () => {
    const listing = {
      refs: await list("refs"),
      objects: await list("objects"),
      manifests: await list("manifests"),
    };
    const result = await garbage(url, listing, new Set(["release"]), now);
    for (const kind of ["manifests", "refs", "objects"] as const)
      for (const name of result[kind]) await rm(join(remote, kind, name));
    return result;
  };

  await main("release", 200, collection({ lua: "release" }));
  await main("old", 100, collection({ lua: "old" }));
  // Ten newer runs, so age alone decides about the first two.
  await main("new-0", 0, collection());
  for (let i = 1; i < 10; i++) {
    await cp(join(remote, "manifests/new-0.json"), join(remote, `manifests/new-${i}.json`));
    times.set(`new-${i}.json`, now - i * day);
  }
  const before = (await list("objects")).length;

  const first = await collect();
  assert.deepEqual(first.manifests, ["old.json"]);
  assert.equal(first.refs.length, 2, "the old lua step and its pack");
  assert.deepEqual([first.objects, first.lost], [[], []]);
  const second = await collect();
  assert.deepEqual([second.manifests, second.refs, second.lost], [[], [], []]);
  assert.ok(second.objects.length > 0 && second.objects.length < before / 2);
  assert.deepEqual((await collect()).objects, []);

  // What is left still serves every kept run, and only the old one rebuilds.
  const rebuilt = async (targets: Target[]) => {
    const built = await temporary(t);
    const ran: string[] = [];
    const store = ciStore({ built, fetched: built, cache: url });
    await buildAll(targets, { store, executor: fake(ran) });
    await closure(
      [...store.used.values()].map(({ record }) => record),
      store.get,
    );
    return ran;
  };
  assert.deepEqual(await rebuilt(collection({ lua: "release" })), []);
  assert.deepEqual(await rebuilt(collection()), []);
  assert.deepEqual(await rebuilt(collection({ lua: "old" })), ["lua"]);

  // A server that says a listed file is missing is not to be believed.
  const [ref] = await list("refs");
  const record = await diskStore(remote).getRef(ref!.name);
  for (const name of [ref!.name, record!]) {
    Object.assign(broken, { status: 404, path: name });
    await assert.rejects(collect(), /doesn't serve it/);
  }
  broken.status = 0;

  for (const { name } of await list("manifests")) await rm(join(remote, "manifests", name));
  await assert.rejects(collect(), /no manifests/);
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
  assert.deepEqual(await trimScratch(directory, { limit: 100 }), { files: 2, bytes: 70 });
  const paths = async () => (await scratchFiles(directory)).map(({ path }) => path).sort();
  assert.deepEqual(await paths(), ["lua/0/small.o", "zlib/1/new.o"]);

  const restored = await scratchFiles(directory);
  await write("zlib/1/new.o", 60, 300);
  await write("app/0/app.o", 5, 300);
  assert.deepEqual(await trimScratch(directory, { limit: 100, restored }), { files: 2, bytes: 65 });
  assert.deepEqual(await paths(), ["app/0/app.o", "zlib/1/new.o"]);
});

test("the downloads a lock file pins are known once it is in the store", async (t) => {
  const store = ciStore({ built: await temporary(t), fetched: await temporary(t) });
  const hash = "a".repeat(64);
  const source = step("source", "1");
  const crates = derive(select(source, "/share/source"), () =>
    fetch("https://example.com/crate", integrity(hash)),
  );
  const targets = [{ name: "app", artifact: tree({ "/crate": crates }) }];
  const executor = { ...fake([]), identity: machineExecutor.identity };
  assert.deepEqual([...(await downloads(targets, store))], []);
  await buildAll([{ name: "source", artifact: source }], { store, executor });
  assert.deepEqual([...(await downloads(targets, store))], [hash]);
});

test("the package collection can be planned", async () => {
  const targets = packages();
  const names = targets.map(({ name }) => name);
  assert.ok(names.includes("zlib") && names.includes("sqlite3") && !names.includes("lib"));
  const archives = await downloads(targets, memoryStore());
  for (const hash of seedHashes()) assert.ok(archives.has(hash));
  assert.ok(archives.size > 5);
  for (const name of names) assert.ok(shardOf(name, 8) >= 0 && shardOf(name, 8) < 8);
});
