// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, exec, host, tree, union } from "../../../build/index.ts";
import { lib, pcre2 } from "../../index.ts";

test("a program links the static library and matches Unicode", async (t) => {
  const { options } = await fixture(t);
  const output = await build(
    exec({
      label: "pcre2-test",
      root: union(
        lib.seed,
        pcre2().dev,
        tree({ "/test/match.c": host(new URL("./match.c", import.meta.url)) }),
      ),
      env: lib.BUILD_ENV,
      argv: [
        "sh",
        "-ec",
        `cc -Wall -Wextra -Werror -o /tmp/match /test/match.c -lpcre2-8
/tmp/match >/out`,
      ],
    }),
    options,
  );
  assert.equal(await (await output.read()).text(), "3 groups, major 12\n");
});
