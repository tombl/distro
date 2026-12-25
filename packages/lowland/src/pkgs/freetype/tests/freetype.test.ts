// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { freetype, pkgconf, python3 } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

// Upstream builds these with Meson. Left out are issue-1063, whose font has to
// be downloaded, and issue-1441, which needs HarfBuzz.
test("freetype passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "freetype-check",
      buildDeps: [freetype(), pkgconf(), python3()],
      build: `
        cd tests
        export FREETYPE_TESTS_DATA_DIR=/build/tests/data
        python3 issue-1469/make-fonts.py a.ttf b.ttf c.ttf d.ttf
        for name in varc outline-reverse issue-1469; do
          cc -o $name/test $name/main.c $(pkg-config --static --cflags --libs freetype2)
        done
        varc/test && echo "varc passed" >>"$out/log"
        outline-reverse/test && echo "outline-reverse passed" >>"$out/log"
        issue-1469/test a.ttf b.ttf c.ttf d.ttf && echo "issue-1469 passed" >>"$out/log"
      `,
    },
    options,
  );
  assert.equal(log, "varc passed\noutline-reverse passed\nissue-1469 passed\n");
});
