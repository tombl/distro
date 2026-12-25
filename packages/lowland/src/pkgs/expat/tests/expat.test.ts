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
      // One test asks for a buffer of 1 GiB.
      maxMemory: 2 * 1024 ** 3,
      build: `
        ./configure --disable-shared --without-docbook
        make -j"$CORES" -C lib
        make -j"$CORES" -C tests runtests
        ./tests/runtests >"$out/log" 2>&1 || true
      `,
    },
    options,
  );
  // The tests run twelve times. The buffer of 1 GiB is there for the first two,
  // but doesn't fit a second time in the 2 GiB a program has here.
  const failed = log.match(/FAIL .*/g) ?? [];
  assert.deepEqual(
    failed.filter((line) => !/chunksize=[1-5] .*: test_buffer_can_grow_to_max /.test(line)),
    [],
  );
  assert.equal(failed.length, 10);
  assert.match(log, /Checks: 5556, Failed: 10$/m);
});
