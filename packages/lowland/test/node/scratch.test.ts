// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { diskScratch } from "../../src/node/index.ts";

test("each scratch id gets a private directory inside the root", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lowland-scratch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "a #1 %20/scratch");
  const scratch = diskScratch(root);
  await assert.rejects(stat(root), { code: "ENOENT" }); // Nothing until it's used.

  for (const id of ["tool", "Tool", "../../escape", "/", ""]) await scratch.open(id);
  const names = await readdir(root);
  assert.equal(names.length, 5);
  for (const name of names) {
    assert.match(name, /^[0-9a-f]{64}$/);
    assert.equal((await stat(join(root, name))).mode & 0o777, 0o700);
  }
  assert.deepEqual(await readdir(dir), ["a #1 %20"]);

  await diskScratch(pathToFileURL(root)).open("tool");
  assert.deepEqual((await readdir(root)).sort(), names.sort());
});
