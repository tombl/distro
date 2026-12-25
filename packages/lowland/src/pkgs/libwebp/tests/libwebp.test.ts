// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { lib, libjpegTurbo, libwebp } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

// Upstream keeps its tests and their images in a repository of their own. This is
// the last commit before it changed them for a release after 1.6.0.
const data = lib.source({
  url: "https://github.com/webmproject/libwebp-test-data/archive/260804d686f0491e0326a50eef491829dae09e9e.tar.gz",
  integrity: "sha256-SZGlsN21VT8Api7Wfkrl+GflrSbGA42TTqgJc6wtwPc=",
});

test("libwebp passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "libwebp-check",
      src: data,
      buildDeps: [libwebp(), libjpegTurbo()],
      build: `
        {
          sh test_dwebp.sh
          sh test_lossless.sh
        } >"$out/log" 2>&1 || { tail -n 30 "$out/log"; exit 1; }
        # Those only decode. test_cwebp.sh compares assembly with C, and here
        # there is only C.
        cwebp -quiet -lossless peak.png -o png.webp
        dwebp -quiet png.webp -ppm -o png.ppm
        cmp png.ppm peak.ppm
        cjpeg peak.ppm >peak.jpg
        cwebp -quiet -lossless peak.jpg -o jpeg.webp
        dwebp -quiet jpeg.webp -ppm -o jpeg.ppm
        djpeg peak.jpg | cmp jpeg.ppm -
      `,
    },
    options,
  );
  assert.match(log, /^DONE$[^]*^ALL TESTS OK$/m);
  assert.equal(log.match(/: OK$/gm)?.length, 960 + 330);
});
