// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, file, tree } from "../../../build/index.ts";
import { check, lib, pkgconf } from "../../index.ts";

test("check reports tests that fail, crash, exit or hang, and goes on", async (t) => {
  const { options } = await fixture(t);
  // checkmk makes a C program of this, with a test for each "#test".
  const tests = file(`#include <signal.h>
#include <stdlib.h>
#include <unistd.h>

static int counter;

#test passes
	ck_assert_int_eq(++counter, 1);
#test has_its_own_memory
	ck_assert_int_eq(++counter, 1);
#test fails
	ck_assert_str_eq("one", "two");
#test crashes
	abort();
#test exits
	exit(3);
#test hangs
	pause();
#test-signal(10) is_signalled
	raise(SIGUSR1);
#main-pre
	tcase_set_timeout(tc1_1, 1);
`);
  const run = lib.pkg(() => ({
    name: "check-example",
    version: "1",
    src: tree({ "/tests.check": tests }),
    buildDeps: [check(), pkgconf()],
    build: `
      checkmk tests.check >tests.c
      cc -o tests tests.c $(pkg-config --static --cflags --libs check)
      ! ./tests >"$out/log" 2>&1
    `,
  }));
  const log = await (await (await build(run(), options)).read("/log")).text();
  assert.match(log, /^42%: Checks: 7, Failures: 1, Errors: 3$/m);
  for (const line of [
    /:F:Core:fails:0: Assertion '"one" == "two"' failed/,
    /:E:Core:crashes:0: .*Received signal \d+ \(Aborted\)/,
    /:E:Core:exits:0: .*Early exit with return value 3/,
    /:E:Core:hangs:0: .*Test timeout expired/,
  ])
    assert.match(log, line);
});
