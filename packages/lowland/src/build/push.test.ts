// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { mkdtemp, rm, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { packTree } from "../erofs/index.ts";
import { diskStore } from "../node/index.ts";
import { s3_server } from "../../test/s3.ts";
import type { Executor } from "./build.ts";
import * as b from "./index.ts";

const text = (value: string) => ({ type: "file", data: new TextEncoder().encode(value) }) as const;

/** Makes a tree with one file, named after the step. A step called "broken" fails. */
function fake(ran: string[]): Executor {
  return {
    identity: "fake/1",
    async run({ label, root }, { ingest }) {
      ran.push(label!);
      if (label === "broken") throw new Error("it is broken");
      return ingest(packTree({ type: "directory", entries: { [label!]: text(root.hash) } }));
    },
  };
}

/** A store in memory that lists what is written to it. */
function counted() {
  const store = b.memoryStore();
  const objects: string[] = [];
  const refs: string[] = [];
  const target: b.Store = {
    ...store,
    async put(blob, hash) {
      objects.push(hash!);
      return store.put(blob, hash);
    },
    async putRef(key, hash) {
      refs.push(key);
      return store.putRef(key, hash);
    },
  };
  return { target, objects, refs };
}

const source = "https://example.invalid/source";
const sources = (t: TestContext) =>
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.href, source);
    return new Response("source");
  });
const hash_of = (value: string) => b.memoryStore().put(new Blob([value]));

const step = (label: string, deps: Record<string, b.Artifact> = {}) =>
  b.exec({ label, root: b.tree({ "/name": b.file(label), ...deps }), argv: ["make"] });

test("whoever reads the store that a build pushed to needs nothing else", async (t) => {
  const download = sources(t);
  const seed = packTree({ type: "directory", entries: { cc: text("compiler") } });
  const lib = step("lib", {
    "/source": b.fetch(source, b.integrity(await hash_of("source"))),
    "/seed": b.image(b.file(new Uint8Array(await seed.arrayBuffer()))),
  });
  const app = step("app", { "/lib": lib });
  const ran: string[] = [];
  const options = { executor: fake(ran), offline: true, whole: true };
  const { target, objects, refs } = counted();
  await b.build(app, { ...options, offline: false, store: b.memoryStore(), push: [target] });
  assert.equal(download.mock.callCount(), 1);
  assert.equal(refs.length, 3, "both steps and the seed");
  assert.equal(new Set(objects).size, objects.length);

  const elsewhere = b.overlayStore(b.memoryStore(), { ...target, writable: false });
  const result = await b.build(app, { ...options, store: elsewhere });
  assert.match(await (await result.read("/app")).text(), /^[0-9a-f]{64}$/);
  assert.deepEqual(ran, ["lib", "app"]);
  // It isn't sent back either.
  await b.build(app, { ...options, store: elsewhere, push: [target] });
  assert.deepEqual([refs.length, new Set(objects).size], [3, objects.length]);
});

test("a build pushes what it finds in the local store, and what it finished before it failed", async () => {
  const store = b.memoryStore();
  const ran: string[] = [];
  const executor = fake(ran);
  await b.build(step("old"), { store, executor });
  const { target, refs } = counted();
  const broken = step("broken", { "/old": step("old"), "/new": step("new") });
  await assert.rejects(b.build(broken, { store, executor, push: [target] }), /it is broken/);
  assert.equal(refs.length, 2);
  ran.length = 0;
  const other = { store: target, executor };
  await b.build(b.tree({ "/old": step("old"), "/new": step("new") }), other);
  assert.deepEqual(ran, []);
});

test("builds side by side push what they share once", async () => {
  const { target, objects, refs } = counted();
  const options = { store: b.memoryStore(), push: [target], executor: fake([]) };
  const shared = step("shared");
  await b.build(shared, { store: options.store, executor: options.executor });
  await Promise.all(
    ["one", "two", "three"].map((name) => b.build(step(name, { "/dep": shared }), options)),
  );
  assert.equal(refs.length, 4);
  assert.equal(new Set(objects).size, objects.length);
});

test("a result that the shared store lost is built and pushed again", async () => {
  const kept = b.memoryStore();
  const lost = new Set<string>();
  const shared: b.Store = {
    ...kept,
    get: async (hash) => (lost.has(hash) ? undefined : kept.get(hash)),
    async put(blob, hash) {
      lost.delete(hash!);
      return kept.put(blob, hash);
    },
  };
  const ran: string[] = [];
  const executor = fake(ran);
  const lib = step("lib");
  const { built } = await b.build(lib, { store: b.memoryStore(), executor, push: [shared] });
  lost.add(built.packs[0]!.pack);
  const store = b.overlayStore(b.memoryStore(), { ...shared, writable: false });
  await b.build(lib, { store, executor, push: [{ ...shared }], whole: true });
  assert.deepEqual(ran, ["lib", "lib"]);
  assert.equal(lost.size, 0);
});

test("a damaged local object is repaired, not pushed", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lowland-push-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = diskStore(directory);
  const ran: string[] = [];
  const executor = fake(ran);
  const lib = step("lib");
  const { built } = await b.build(lib, { store, executor });
  const { pack } = built.packs[0]!;
  await truncate(fileURLToPath((await store.file(pack))!), 100);
  const target = b.memoryStore();
  await b.build(lib, { store, executor, push: [target] });
  assert.deepEqual(ran, ["lib", "lib"]);
  assert.ok((await target.get(pack))!.size > 100);
});

test("a build that can't push fails, and one that is cancelled doesn't wait", async () => {
  const store = b.memoryStore();
  const executor = fake([]);
  const push = (put: b.Store["put"]) => [{ ...b.memoryStore(), put }];
  await assert.rejects(
    b.build(step("a"), {
      store,
      executor,
      push: push(async () => Promise.reject(new Error("full"))),
    }),
    /^Error: full$/,
  );
  const controller = new AbortController();
  const stuck = push(async () => {
    controller.abort(new Error("enough"));
    return new Promise(() => {});
  });
  await assert.rejects(
    b.build(step("a"), { store, executor, push: stuck, signal: controller.signal }),
    /^Error: enough$/,
  );
  await assert.rejects(
    b.build(step("a"), { store, push: [b.httpStore("https://example.invalid")] }),
    /can't push to a read-only store/,
  );
});

test("s3Store() keeps httpStore()'s layout in a bucket, and signs each request", async (t) => {
  const server = await s3_server(t);
  const env = { ...process.env };
  t.after(() => (process.env = env));
  Object.assign(process.env, server.env);
  const store = b.s3Store("s3://bucket/some/path");
  const hash = await store.put(new Blob(["object"]));
  const key = "a".repeat(64);
  assert.equal(await store.getRef(key), undefined);
  await store.putRef(key, hash);
  assert.equal(await store.getRef(key), hash);
  assert.equal(await (await store.get(hash))!.text(), "object");
  assert.equal(await store.get(key), undefined);
  assert.deepEqual(
    [...server.files.keys()],
    [`/bucket/some/path/objects/${hash}`, `/bucket/some/path/refs/${key}`],
  );

  server.requests.length = 0;
  await store.put(new Blob(["object"]), hash);
  assert.deepEqual(server.requests, [`HEAD /bucket/some/path/objects/${hash}`]);
  await assert.rejects(store.put(new Blob(["other"]), hash), /expected an object with hash/);

  // Each new attempt is signed and sent whole.
  server.busy = 1;
  await store.putRef(key, hash);
  assert.deepEqual(server.requests.slice(1), Array(2).fill(`PUT /bucket/some/path/refs/${key}`));

  process.env.AWS_ACCESS_KEY_ID = "stranger";
  await assert.rejects(b.s3Store("s3://bucket").put(new Blob(["x"])), /^Error: HEAD .*: 403 /);
  delete process.env.AWS_ACCESS_KEY_ID;
  process.env.AWS_ENDPOINT_URL = "";
  assert.throws(
    () => b.s3Store("s3://bucket"),
    /^Error: set AWS_ACCESS_KEY_ID, AWS_ENDPOINT_URL to use s3:\/\/bucket$/,
  );
  assert.throws(() => b.s3Store("https://example.invalid"), /expected s3:\/\/bucket/);
});
