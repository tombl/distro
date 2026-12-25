// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { build, exec, file, tree } from "../build/index.ts";
import { directory, file as file_node, list } from "../../test/trees.ts";
import { diskStore } from "./store.ts";

async function temporary_directory(t: test.TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), "lowland-store-"));
  t.after(() => rm(directory, { recursive: true }));
  return directory;
}

test("a disk store keeps contents and results", async (t) => {
  const directory = await temporary_directory(t);
  const store = diskStore(path.join(directory, "new", "store"));
  assert.equal(await store.get("0".repeat(64)), undefined);
  assert.equal(await store.getResult("key"), undefined);

  const hash = await store.put(new Blob(["contents"]));
  assert.equal(hash, "d1b2a59fbea7e20077af9f91b27e95e865061b270be03ff539ab3b73587882e8");
  await store.putResult("key", "one");
  await store.putResult("key", "two");

  const again = diskStore(path.join(directory, "new", "store"));
  assert.equal(await (await again.get(hash))?.text(), "contents");
  assert.equal(await again.getResult("key"), "two");
});

test("writing the same contents again doesn't disturb what is reading them", async (t) => {
  const directory = await temporary_directory(t);
  const stores = Array.from({ length: 8 }, () => diskStore(directory));
  const contents = new Blob(["x".repeat(100_000)]);
  const [hash] = await Promise.all(stores.map((store) => store.put(contents)));
  const open = await stores[0]!.get(hash!);
  await Promise.all(stores.map((store) => store.put(contents)));
  assert.equal((await open!.text()).length, 100_000);
  assert.deepEqual(await readdir(path.join(directory, "temporary")), []);
});

test("contents that a crash cut short are replaced", async (t) => {
  const directory_name = await temporary_directory(t);
  const store = diskStore(directory_name);
  let runs = 0;
  const executor = {
    identity: "test",
    async run() {
      runs++;
      return directory({ a: file_node("contents of a"), d: directory({ b: file_node("b") }) });
    },
  };
  const step = exec({ root: tree({ "/in": file("in") }), argv: ["make"] });
  const run = async () => list(await build(step, { store, executor }));
  const expected = await run();
  const folder = path.join(directory_name, "contents");
  for (const name of await readdir(folder)) {
    const file = path.join(folder, name);
    const before = await readFile(file);
    if (before.length < 2) continue;
    await truncate(file, 1);
    assert.deepEqual(await run(), expected);
    assert.deepEqual(await readFile(file), before);
  }
  await writeFile(path.join(folder, "unrelated"), "");
  assert.deepEqual(await run(), expected);
  assert.ok(runs > 1);
});

test("a disk store reports a directory it can't use", async (t) => {
  const file = path.join(await temporary_directory(t), "file");
  await writeFile(file, "");
  await assert.rejects(diskStore(file).put(new Blob(["a"])), /ENOTDIR|EEXIST/);
});
