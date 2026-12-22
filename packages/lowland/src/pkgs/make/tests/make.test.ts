// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { make } from "../../index.ts";

const MAKEFILE = `
all: out
out: mid
	cat mid > out
	echo done >> out
mid: in
	cat in > mid
	echo mid-built >> mid
in:
	echo in-built > in

world: $(shell echo w1 w2)
w1:
	echo one > w1
w2:
	echo two > w2

fails:
	echo before
	false
	echo after > should-not-exist

.PHONY: all world clean
clean:
	rm -f in mid out w1 w2
`;

test("make runs recipes with the shell it depends on", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, make(), options);
  assert.match(await guest.text(["make", "--version"]), /^GNU Make 4\.4\.1\n/);
  await guest.fs.writeTextFile("/tmp/Makefile", MAKEFILE);

  await t.test("targets build after what they depend on", async () => {
    await guest.sh("make");
    assert.equal(await guest.sh("cat out"), "in-built\nmid-built\ndone\n");
  });

  await t.test("a second run has nothing to do", async () => {
    assert.match(await guest.text(["make"]), /Nothing to be done|up to date/);
  });

  await t.test("$(shell) names targets, which build in parallel", async () => {
    await guest.sh("make clean; make -j2 world");
    assert.equal(await guest.sh("cat w1 w2"), "one\ntwo\n");
  });

  await t.test("a failing command stops its target", async () => {
    const { status, stdout, stderr } = await guest.run(["make", "fails"], { cwd: "/tmp" });
    assert.equal(status.code, 2);
    assert.match(new TextDecoder().decode(stdout), /before/);
    assert.match(new TextDecoder().decode(stderr), /\[Makefile:\d+: fails\] Error 1/);
    await assert.rejects(guest.fs.stat("/tmp/should-not-exist"), { code: "ENOENT" });
  });
});
