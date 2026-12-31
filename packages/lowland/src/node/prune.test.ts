// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { type Executor, build } from "../build/build.ts";
import { type Artifact, exec, file, prebuilt, tree } from "../build/index.ts";
import { packTree } from "../erofs/index.ts";
import { type DiskStore, diskStore } from "./index.ts";
import { prune } from "./prune.ts";

const DAY = 24 * 60 * 60 * 1000;

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "lowland-prune-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // Two processes that share a directory.
  return { directory, store: diskStore(directory), other: diskStore(directory) };
}

/** Prunes what no build has used since `time`. */
const prune_unused_since = async (store: DiskStore, time: number) => {
  await rm(new URL("pruned", store.directory), { force: true });
  await prune(store, time + 30 * DAY);
};

/** A moment that everything before is older than. */
async function moment() {
  await setTimeout(20);
  const time = Date.now();
  await setTimeout(20);
  return time;
}

/** Stands in for a machine. `during` runs in the middle of a step. */
function executor(ran: string[], during = async () => {}): Executor {
  return {
    identity: "test/1",
    async run({ argv: [name], root }, { ingest, store, trees }) {
      ran.push(name!);
      await during();
      const [input] = await trees.read(root.hash);
      const text = input!.kind === "file" && (await (await store.get(input!.hash))!.text());
      const data = new TextEncoder().encode(`${name} from ${text}`);
      return ingest(
        packTree({ type: "directory", entries: { out: { type: "file", data, mode: 0o644 } } }),
      );
    },
  };
}

const step = (name: string, input: string | Artifact) =>
  exec({
    argv: [name],
    root: tree({ "/input": typeof input === "string" ? file(input) : input }),
  });

const objects = async (directory: string) => (await readdir(join(directory, "objects"))).length;

test("prune keeps what builds use, and what it deletes is built again", async (t) => {
  const { directory, store } = await setup(t);
  const ran: string[] = [];
  const options = { store, executor: executor(ran) };
  const run = async (name: string) => {
    const result = await build(step(name, "a source"), options);
    assert.equal(await (await result.read("/out")).text(), `${name} from a source`);
  };
  await run("one");
  await run("two");
  const all = await objects(directory);
  await prune_unused_since(store, Date.now() - DAY);
  assert.equal(await objects(directory), all);

  const time = await moment();
  await run("one");
  // The first notices that two's result is unused, and the next deletes its files.
  await prune_unused_since(store, time);
  await prune_unused_since(store, time);
  assert.ok((await objects(directory)) < all);
  await run("one");
  assert.deepEqual(ran, ["one", "two"]);
  await run("two");
  assert.deepEqual(ran, ["one", "two", "two"]);
  await prune(store, Date.now() + DAY / 2);
  await run("two");
  assert.deepEqual(ran, ["one", "two", "two"]);
});

test("prune drops a recent result that has lost a file", async (t) => {
  const { directory, store } = await setup(t);
  const ran: string[] = [];
  const options = { store, executor: executor(ran) };
  const { built } = await build(step("one", "a source"), options);
  await rm(join(directory, "objects", built.packs[0]!.index));
  await prune_unused_since(store, Date.now() - DAY);
  const result = await build(step("one", "a source"), options);
  assert.equal(await (await result.read("/out")).text(), "one from a source");
  assert.deepEqual(ran, ["one", "one"]);
});

test("prune drops what was cut short, and still cleans the rest", async (t) => {
  const { directory, store } = await setup(t);
  const ran: string[] = [];
  const options = { store, executor: executor(ran) };
  const run = async (name: string) =>
    (await (await build(step(name, "a source"), options)).read("/out")).text();
  await run("one");
  const refs = await readdir(join(directory, "refs"));
  const records = await Promise.all(refs.map((key) => store.getRef(key)));
  await run("two");
  // One of each kind of record, and a ref.
  for (const record of records) await truncate(join(directory, "objects", record!), 5);
  const others = (await readdir(join(directory, "refs"))).filter((key) => !refs.includes(key));
  await truncate(join(directory, "refs", others[0]!), 3);
  await prune_unused_since(store, Date.now() - DAY);
  assert.deepEqual(await readdir(join(directory, "refs")), others.slice(1));
  assert.equal(await run("one"), "one from a source");
  assert.equal(await run("two"), "two from a source");
});

test("prune keeps a tree in use open to prebuilt()", async (t) => {
  const { store } = await setup(t);
  const options = { store, executor: executor([]) };
  const { hash } = await build(step("one", "a source"), options);
  const time = await moment();
  await build(step("one", "a source"), options);
  await prune_unused_since(store, time);
  await prune_unused_since(store, time);
  const reopened = await build(prebuilt(hash!), { store });
  assert.equal(await (await reopened.read("/out")).text(), "one from a source");
});

test("prune leaves a running build what it uses", async (t) => {
  const { store, other } = await setup(t);
  // Left by earlier builds: a source, a step to reuse, and a source nothing refers to.
  await build(step("old", "an old source"), { store, executor: executor([]) });
  await build(file("another old source"), { store });
  const time = await moment();

  const ran: string[] = [];
  const during = () => prune_unused_since(other, time);
  const options = { store, executor: executor(ran, during) };
  const app = await build(
    tree({ "/a": step("new", "another old source"), "/b": step("old", "an old source") }),
    options,
  );
  assert.deepEqual(ran, ["new"], "each step ran at most once");
  await during();
  // As the command does when it writes the result.
  assert.equal(await (await app.read("/a/out")).text(), "new from another old source");
  assert.equal(await (await app.read("/b/out")).text(), "old from an old source");
});

test("a file that a build has open can still be read after its use is noted", async (t) => {
  const { store, other } = await setup(t);
  const hash = await store.put(new Blob(["contents"]));
  const open = (await store.get(hash))!;
  await setTimeout(20);
  await other.put(new Blob(["contents"]));
  assert.equal(await open.text(), "contents");
});
