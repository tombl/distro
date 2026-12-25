// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { zlib } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("libpng passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "libpng-check",
      buildDeps: [zlib()],
      build: `
        ./configure --disable-shared
        make -j"$CORES" check >"$out/log" 2>&1 || { cat test-suite.log; exit 1; }
      `,
    },
    options,
  );
  assert.match(log, /^# TOTAL: 36$/m);
  assert.match(log, /^# PASS: +36$/m);
});
