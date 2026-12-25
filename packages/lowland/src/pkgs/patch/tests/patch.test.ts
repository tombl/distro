// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, patch } from "../../index.ts";

const ORIGINAL = "line1\nline2\nline3\n";
const CHANGED = "line1\nCHANGED\nline3\n";
const DIFF = `--- f.txt
+++ f.txt
@@ -1,3 +1,3 @@
 line1
-line2
+CHANGED
 line3
`;

test("patch applies, reverses and rejects a diff", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, patch(), options);
  assert.match(await guest.text(["patch", "--version"]), /^GNU patch 2\.7\.6\n/);

  await guest.fs.writeTextFile("/tmp/f.txt", ORIGINAL);
  await guest.fs.writeTextFile("/tmp/f.diff", DIFF);
  await guest.text(["patch", "-i", "f.diff"]);
  assert.equal(await guest.fs.readTextFile("/tmp/f.txt"), CHANGED);
  await guest.text(["patch", "-R", "-i", "f.diff"]);
  assert.equal(await guest.fs.readTextFile("/tmp/f.txt"), ORIGINAL);

  const other = "totally\ndifferent\nstuff\n";
  await guest.fs.writeTextFile("/tmp/other.txt", other);
  const { status } = await guest.run(["patch", "-f", "-i", "f.diff", "other.txt"], { cwd: "/tmp" });
  assert.equal(status.code, 1);
  assert.equal(await guest.fs.readTextFile("/tmp/other.txt"), other);
  assert.match(await guest.fs.readTextFile("/tmp/other.txt.rej"), /^\+CHANGED$/m);
});

test("GNU patch takes the place of BusyBox's when both are installed", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), patch()), options);
  assert.match(await guest.sh("patch --version"), /^GNU patch/);
});
