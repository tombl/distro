// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import pin from "../source.json" with { type: "json" };

test("expat passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "expat-check",
      // One test parses a document of 70 MB, which takes more than the default.
      maxMemory: 2 * 1024 ** 3,
      // Left out: a test that fills a buffer of 1 GiB in every round. That
      // only fits in 2 GiB while the free memory is in one piece.
      build: `
        sed -i '/tcase_add_test.*test_buffer_can_grow_to_max/d' tests/basic_tests.c
        ./configure --disable-shared --without-docbook
        make -j"$CORES" -C lib
        make -j"$CORES" -C tests runtests
        ./tests/runtests >"$out/log" 2>&1 || true
      `,
    },
    options,
  );
  assert.deepEqual(log.match(/FAIL .*/g) ?? [], []);
  assert.match(log, /Checks: 5544, Failed: 0$/m);
});
