// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, exec, host, tree, union } from "../../../build/index.ts";
import { lib, muslObstack } from "../../index.ts";

test("a program grows objects and frees them together", async (t) => {
  const { options } = await fixture(t);
  const output = await build(
    exec({
      label: "musl-obstack-test",
      root: union(
        lib.seed,
        muslObstack(),
        tree({ "/test/grow.c": host(new URL("./grow.c", import.meta.url)) }),
      ),
      env: lib.BUILD_ENV,
      argv: [
        "sh",
        "-ec",
        `cc -Wall -Wextra -Werror -o /tmp/grow /test/grow.c -lobstack
/tmp/grow >/out`,
      ],
    }),
    options,
  );
  assert.equal(
    await (await output.read()).text(),
    "0 1 2 3 4 5 6 7 8 9\nlast of 100000: 99999\nfreed\n",
  );
});
