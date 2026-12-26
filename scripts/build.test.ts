// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { file, tree } from "../packages/lowland/src/build/index.ts";

test("a result that can't be written leaves the last one in place", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "build-"));
  t.after(() => rm(directory, { recursive: true }));
  process.env.LOWLAND_BUILT = join(directory, "store");
  const { write } = await import("./build.ts");
  const path = join(directory, "out/site");
  await write(tree({ "/a": file("one"), "/old": file("") }), path);
  await write(tree({ "/a": file("two") }), path);
  assert.deepEqual(await readdir(path), ["a"]);

  // Longer than a path can be on Linux.
  const deep = `/${"n".repeat(250)}`.repeat(20);
  await assert.rejects(write(tree({ [deep]: file("") }), path), /ENAMETOOLONG/);
  assert.equal(await readFile(join(path, "a"), "utf8"), "two");
  assert.deepEqual(await readdir(join(directory, "out")), ["site"]);
});
