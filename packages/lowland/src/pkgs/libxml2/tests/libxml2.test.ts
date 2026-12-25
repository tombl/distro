// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build } from "../../../build/index.ts";
import { lib, pkgconf, zlib } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("libxml2 passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const tested = lib.pkg(() => ({
    name: "libxml2-check",
    version: pin.version,
    src: lib.source(pin),
    buildDeps: [pkgconf(), zlib()],
    build: `
      ./configure --disable-shared --without-python --without-modules --with-zlib
      make -j"$CORES" check >"$out/log" 2>&1 || { tail -n 200 "$out/log"; exit 1; }
    `,
  }));
  const log = await (await (await build(tested(), options)).read("/log")).text();
  assert.match(log, /Total [1-9]\d* tests, no errors/);
});
