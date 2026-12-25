// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import pin from "../source.json" with { type: "json" };

test("oniguruma passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "oniguruma-check",
      build: `
        ./configure --disable-shared --enable-posix-api
        make -j"$CORES" check >"$out/log" 2>&1 || { cat "$out/log"; exit 1; }
      `,
    },
    options,
  );
  assert.match(log, /^# TOTAL: 8$/m);
  assert.match(log, /^# PASS: +8$/m);
});
