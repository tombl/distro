// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { libgpgError } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("libksba passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "libksba-check",
      buildDeps: [libgpgError()],
      build: `
        ./configure --disable-doc
        make -j"$CORES" SUBDIRS="m4 gl src"
        make -C tests check >"$out/log" 2>&1 || { cat "$out/log"; exit 1; }
      `,
    },
    options,
  );
  assert.deepEqual(log.match(/^FAIL.*/gm) ?? [], []);
  assert.match(log, /^All 7 tests passed$/m);
});
