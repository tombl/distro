// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { build, file, memoryStore, tree } from "../../src/build/index.ts";
import { lib } from "../../src/pkgs/index.ts";

const data = lib.pkg(() => ({
  name: "data",
  version: "1",
  output: tree({ "/data": file("contents") }),
}));
const base = lib.pkg(({ revision = 0 }) => ({
  name: "base",
  version: "2",
  license: "MIT",
  runtimeDeps: [data(), data()],
  apk: { revision, description: "Base system", provides: ["virtual-base"], replaces: ["old-base"] },
}));

test("a group contributes its dependencies to the tree and only metadata to its APK", async () => {
  const store = memoryStore();
  const group = await build(base(), { store });
  assert.equal(await (await group.read("/data")).text(), "contents");
  const empty = await build(tree({}), { store });
  assert.equal((await build(base().output, { store })).hash, empty.hash);
  const next = base({ revision: 1 });
  assert.equal((await build(next, { store })).hash, group.hash);
  const { source } = lib.apk(next);
  assert.ok(source.kind === "exec" && source.root.source.kind === "tree");
  assert.equal(new Map(source.root.source.entries).get("/package"), next.output);
  const info = source.argv.filter((_, i, args) => args[i - 1] === "--info");
  assert.deepEqual(info, [
    "arch:wasm32",
    "depends:data",
    "description:Base system",
    "license:MIT",
    "name:base",
    "origin:base",
    "provides:virtual-base",
    "replaces:old-base",
    "version:2-r1",
  ]);
});

test("repository rejects invalid and duplicate names before running a machine", () => {
  assert.throws(() => lib.apk.repository([]), /empty APK/);
  assert.throws(() => lib.apk(base({ revision: -1 })), /invalid APK revision/);
  assert.throws(() => lib.apk.repository([base(), base()]), /duplicate APK/);
  assert.throws(
    () => lib.apk.repository([base()], { files: { "base-2-r0.apk": file("") } }),
    /duplicate APK/,
  );
  assert.throws(
    () => lib.apk.repository([], { files: { "../app.apk": file("") } }),
    /invalid APK filename/,
  );
});
