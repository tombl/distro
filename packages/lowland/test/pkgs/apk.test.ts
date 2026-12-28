// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { build, file, memoryStore, tree } from "../../src/build/index.ts";
import * as pkgs from "../../src/pkgs/index.ts";

const { lib } = pkgs;

const data = lib.pkg(() => ({
  name: "data",
  version: "1",
  output: tree({ "/data": file("contents") }),
}));
const base = lib.pkg(({ revision = 0 }) => ({
  name: "base",
  version: "2",
  description: "Base system",
  license: "MIT",
  runtimeDeps: [data(), data()],
  apk: { revision, provides: ["virtual-base"], replaces: ["old-base"] },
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

test("an extra output is upgraded with its package", () => {
  const next = lib.pkg(() => ({
    name: "app",
    version: "1",
    description: "An app",
    license: "MIT",
    src: tree({}),
    build: "make",
    outputs: { dev: true },
    apk: { revision: 3, replaces: ["old-app"] },
  }))();
  for (const [pkg, replaces] of [
    [next, ["replaces:old-app"]],
    [next.dev, []],
  ] as const) {
    const { source } = lib.apk(pkg);
    assert.ok(source.kind === "exec");
    assert.ok(source.argv.includes("version:1-r3"), pkg.name);
    assert.deepEqual(
      source.argv.filter((arg) => arg.startsWith("replaces:")),
      replaces,
    );
  }
});

test("an APK needs a description and a license", () => {
  assert.throws(() => lib.apk(data()), /^TypeError: data needs a description to be packed/);
  const unlicensed = lib.pkg(() => ({ name: "app", version: "1", description: "An app" }));
  assert.throws(() => lib.apk(unlicensed()), /^TypeError: app needs a license to be packed/);
});

test("every package here can be packed, with a description worth listing", () => {
  const { lib: _, Package, ...recipes } = pkgs;
  for (const recipe of Object.values(recipes)) {
    const pkg: pkgs.lib.Package = recipe();
    // Lists show it after the name.
    const { name, description = "" } = pkg;
    assert.ok(!description.toLowerCase().startsWith(name), `${name}: ${description}`);
    assert.doesNotMatch(description, /\.$/, name);
    for (const output of [pkg, ...Object.values(pkg)])
      if (output instanceof Package) lib.apk(output);
  }
  assert.equal(
    pkgs.bzip2().dev.description,
    "Compress and decompress .bz2 files (development files)",
  );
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
