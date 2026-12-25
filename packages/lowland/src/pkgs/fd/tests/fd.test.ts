// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, fd, lib } from "../../index.ts";

test("fd finds files by name, and runs commands on them", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), fd()), options, { cpus: 2 });
  assert.equal(await guest.text(["fd", "--version"]), "fd 10.5.2\n");
  await guest.sh("mkdir -p work/sub; echo text > work/input.txt; touch work/sub/.input.txt");
  assert.equal(await guest.text(["fd", "^input[.]txt$", "work"]), "work/input.txt\n");
  assert.equal(
    await guest.sh("fd --hidden --extension txt . work | sort"),
    "work/input.txt\nwork/sub/.input.txt\n",
  );
  assert.equal(await guest.text(["fd", "input", "work", "--exec", "cat"]), "text\n");
});
