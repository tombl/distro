// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import pin from "../source.json" with { type: "json" };

test("pcre2 passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "pcre2-check",
      build: `
        ./configure --disable-shared --disable-jit --disable-pcre2grep-callout-fork
        make -j"$CORES" check >"$out/log" 2>&1 || { cat "$out/log" test-suite.log; exit 1; }
      `,
    },
    options,
  );
  assert.match(log, /^# TOTAL: 3$/m);
  assert.match(log, /^# PASS: +3$/m);
});
