// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, diffutils, lib } from "../../index.ts";

test("diffutils compare files", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), diffutils()), options);
  /** Runs a command that finds differences, for which these exit with 1. */
  const differ = async (...argv: string[]) => {
    const { status, stdout } = await guest.run(argv, { cwd: "/tmp" });
    assert.equal(status.code, 1);
    return new TextDecoder().decode(stdout);
  };
  assert.match(await guest.text(["diff", "--version"]), /^diff \(GNU diffutils\) 3\.10\n/);
  await guest.fs.writeTextFile("/tmp/old", "alpha\nbeta\ngamma\n");
  await guest.fs.writeTextFile("/tmp/new", "alpha\nBETA\ngamma\n");

  assert.equal(await differ("diff", "old", "new"), "2c2\n< beta\n---\n> BETA\n");
  assert.equal(
    await differ("diff", "-u", "--label=a", "--label=b", "old", "new"),
    "--- a\n+++ b\n@@ -1,3 +1,3 @@\n alpha\n-beta\n+BETA\n gamma\n",
  );
  assert.equal(await guest.text(["diff", "old", "old"]), "");
  assert.equal(await guest.text(["cmp", "old", "old"]), "");
  assert.equal(await differ("cmp", "old", "new"), "old new differ: char 7, line 2\n");

  await t.test("diff3 merges, with diff as its child", async () => {
    await guest.fs.writeTextFile("/tmp/mine", "ONE\ntwo\nthree\n");
    await guest.fs.writeTextFile("/tmp/base", "one\ntwo\nthree\n");
    await guest.fs.writeTextFile("/tmp/yours", "one\ntwo\nTHREE\n");
    assert.equal(await guest.sh("diff3 -m mine base yours"), "ONE\ntwo\nTHREE\n");
  });

  await t.test("sdiff puts files side by side", async () => {
    assert.match(await differ("sdiff", "-w", "30", "old", "new"), /^beta\s+\|\s+BETA$/m);
  });

  await t.test("diff --paginate runs pr, from coreutils", async () => {
    assert.match(
      await differ("diff", "--paginate", "old", "new"),
      /diff --paginate old new +Page 1\n/,
    );
  });
});
