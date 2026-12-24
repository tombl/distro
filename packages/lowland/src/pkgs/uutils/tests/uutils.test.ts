// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, uutils } from "../../index.ts";

test("uutils' coreutils runs each command by name", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), uutils()), options);
  const coreutils = (...argv: string[]) => guest.text(["coreutils", ...argv]);
  await guest.fs.writeTextFile("/tmp/numbers", "one\ntwo\nthree\n");
  assert.equal(await coreutils("cat", "numbers"), "one\ntwo\nthree\n");
  // Upstream's tac maps the file.
  assert.equal(await coreutils("tac", "numbers"), "three\ntwo\none\n");
  assert.equal(await guest.sh("cat numbers | coreutils tac"), "three\ntwo\none\n");
  assert.equal(await coreutils("sort", "numbers"), "one\nthree\ntwo\n");
  // Times go through a struct that has padding here.
  await coreutils("touch", "--date=2001-02-03T04:05:06Z", "numbers");
  assert.equal(await guest.text(["stat", "-c", "%Y %s", "numbers"]), "981173106 14\n");
  await coreutils("cp", "--preserve=timestamps", "numbers", "copy");
  assert.equal(await guest.text(["stat", "-c", "%Y", "copy"]), "981173106\n");
  assert.match(await coreutils("ls", "-l", "numbers"), /^-rw-r--r-- 1 .* 14 .* numbers\n$/);
});
