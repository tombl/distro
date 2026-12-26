// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { host, tree, union } from "../../../build/index.ts";
import { zlib } from "../../index.ts";
import { configure, src } from "../recipe.ts";
import pin from "../source.json" with { type: "json" };

// ctest.txt is what upstream's CMake generates on x86-64 for ENABLE_SHARED=0
// and WITH_SIMD=0: the commands in CTestTestfile.cmake, without their paths.
test("libjpeg-turbo passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "libjpeg-turbo-check",
      src: union(src, tree({ "/ctest.txt": host(new URL("./ctest.txt", import.meta.url)) })),
      buildDeps: [zlib()],
      build: `
        ${configure}
        make -j"$CORES" all tests
        passed=0 failed=0
        while read -r command; do
          if eval "$command" </dev/null >output 2>&1; then
            passed=$((passed + 1))
          else
            failed=$((failed + 1)); echo "failed: $command"; tail -n 5 output
          fi
        done <ctest.txt
        echo "$passed passed, $failed failed" >"$out/log"
        cat "$out/log"
        test $failed = 0
      `,
    },
    options,
  );
  assert.equal(log, "332 passed, 0 failed\n");
});
