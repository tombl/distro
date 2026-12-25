// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { file, tree } from "../../src/build/value.ts";
import recipe from "../../src/pkgs/ccache/recipe.ts";
import { ccache } from "../../src/pkgs/lib/ccache.ts";
import { type Package, pkg } from "../../src/pkgs/lib/pkg.ts";
import { BUILD_ENV } from "../../src/pkgs/lib/seed.ts";

function command(pkg: Package) {
  const { source } = pkg.output;
  assert.ok(source.kind === "select" && source.tree.source.kind === "exec");
  return source.tree.source;
}

const options = {
  name: "hello",
  version: "1",
  src: tree({ "/hello.c": file("") }),
  build: "cc -c hello.c",
};

test("ccache runs a build's compilers from a cache kept by package name", () => {
  const step = command(pkg(() => ({ ...options, cache: ccache() }))());
  assert.deepEqual(step.caches, [["/cache/ccache", "hello"]]);
  const env = Object.fromEntries(step.env);
  assert.equal(env.PATH, `/usr/lib/ccache:${BUILD_ENV.PATH}`);
  assert.equal(env.CCACHE_DIR, "/cache/ccache");
  assert.ok(step.root.source.kind === "merge");
  const added = step.root.source.trees[1]!.source;
  assert.ok(added.kind === "union");
  const deps = added.trees[0]!.source;
  assert.ok(deps.kind === "union" && deps.trees.includes(recipe().output));
});

test("packages can share a ccache by id", () => {
  assert.deepEqual(ccache("shared")("hello").caches, { "/cache/ccache": "shared" });
});

test("ccache itself builds without a cache", () => {
  assert.deepEqual(command(recipe()).caches, []);
});
