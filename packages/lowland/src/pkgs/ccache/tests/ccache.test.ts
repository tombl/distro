// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, file, tree } from "../../../build/index.ts";
import { diskScratch } from "../../../node/index.ts";
import { lib } from "../../index.ts";

test("ccache reuses one unchanged translation unit and preserves the output", async (t) => {
  const { options, scratch } = await fixture(t);
  const program = lib.pkg(({ value = 1, cached = true }) => ({
    name: "example",
    version: "1",
    cache: cached ? lib.ccache() : undefined,
    src: tree({
      "/one.c": file("int one(void) { return 1; }"),
      "/two.c": file(`int two(void) { return ${value}; }`),
    }),
    build: `
      cc -g -c one.c -o "$out/one.o"
      cc -g -c two.c -o "$out/two.o"
      ${cached ? "ccache -s" : ""}
    `,
  }));
  await build(program(), { ...options, scratch: diskScratch(scratch) });
  let stats = "";
  const warm = await build(program({ value: 2 }), {
    ...options,
    scratch: diskScratch(scratch),
    onProgress(event) {
      if (event.type === "log") stats += Buffer.from(event.chunk).toString();
    },
  });
  assert.match(stats, /cache hit \((direct|preprocessed)\)\s+1\b/);
  assert.match(stats, /cache miss\s+3\b/);
  const clean = await build(program({ value: 2, cached: false }), options);
  assert.equal(warm.hash, clean.hash);
});
