// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, exec, host, tree, union } from "../../../build/index.ts";
import { lib, libbsd } from "../../index.ts";

test("a program uses random numbers, strings, a pid file and its title", async (t) => {
  const { options } = await fixture(t);
  const output = await build(
    exec({
      label: "libbsd-test",
      root: union(
        lib.seed,
        libbsd(),
        tree({ "/test/bsd.c": host(new URL("./bsd.c", import.meta.url)) }),
      ),
      env: lib.BUILD_ENV,
      argv: [
        "sh",
        "-ec",
        `cc -Wall -Wextra -Werror -o /tmp/bsd /test/bsd.c -lbsd -lmd
/tmp/bsd >/out`,
      ],
    }),
    options,
  );
  assert.equal(
    await (await output.read()).text(),
    `random: 4000 different numbers from 4 threads
below 6: 0 1 2 3 4 5
strtonum: 42, then too large
strlcpy: hel, of 5
humanize: 1.5G
vis: a\\sb\\n
pid file: ours
title: bsd: waiting
`,
  );
});
