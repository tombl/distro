// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, file, tree } from "../../../build/index.ts";
import * as pkgs from "../../index.ts";

const { lib } = pkgs;

test("a build that installs a file under a linked directory fails", async (t) => {
  const { options } = await fixture(t);
  const install = (command: string) =>
    lib.pkg(() => ({
      name: "stray",
      version: "1",
      src: tree({}),
      root: lib.seed,
      outputs: { dev: true },
      build: command,
    }))();
  await assert.rejects(
    build(install('mkdir "$out/bin" && : > "$out/bin/x"'), options),
    /\/out\/out\/bin should be in \/usr\/bin or \/usr\/lib/,
  );
  await assert.rejects(
    build(install('mkdir "$dev/lib" && : > "$dev/lib/x.a"'), options),
    /\/out\/dev\/lib should be in \/usr\/bin or \/usr\/lib/,
  );
  await build(install('mkdir -p "$out/usr/bin" && : > "$out/usr/bin/x"'), options);
});

// BusyBox's patch takes no hunk whose context differs at all.
const ORIGINAL = "one\ntwo\nthree\nfour\nfive\nsix\n";
const PATCH = `--- a/text
+++ b/text
@@ -1,6 +1,6 @@
 changed since
 two
 three
-four
+4
 five
 six
`;

test("patches are applied by GNU patch, not BusyBox's", async (t) => {
  const { options } = await fixture(t);
  const patched = lib.patch(tree({ "/text": file(ORIGINAL) }), [file(PATCH)]);
  const result = await build(patched, options);
  assert.equal(await (await result.read("/text")).text(), ORIGINAL.replace("four", "4"));
});

test("a build runs its dependencies' programs, not the shell's own", async (t) => {
  const { options } = await fixture(t);
  const versions = lib.pkg(() => ({
    name: "versions",
    version: "1",
    src: tree({}),
    buildDeps: [pkgs.patch()],
    build: "patch --version > $out/patch; make --version > $out/make",
  }));
  const result = await build(versions(), options);
  assert.match(await (await result.read("/patch")).text(), /^GNU patch /);
  assert.match(await (await result.read("/make")).text(), /^GNU Make /);
});
