// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import pin from "../source.json" with { type: "json" };

test("npth passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "npth-check",
      // Left out: t-fork, which checks that fork() works after npth_init().
      build: `
        ./configure
        make -j"$CORES" -C src
        tests="t-mutex t-thread t-cond"
        make -C tests check TESTS="$tests" noinst_PROGRAMS="$tests" >"$out/log" 2>&1 || { cat "$out/log"; exit 1; }
      `,
    },
    options,
  );
  assert.deepEqual(log.match(/^FAIL.*/gm) ?? [], []);
  assert.match(log, /^All 3 tests passed$/m);
});
