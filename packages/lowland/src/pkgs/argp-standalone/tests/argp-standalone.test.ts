// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, exec, host, tree, union } from "../../../build/index.ts";
import { lib, argpStandalone } from "../../index.ts";

test("a program parses its options and prints its help", async (t) => {
  const { options } = await fixture(t);
  const output = await build(
    exec({
      label: "argp-standalone-test",
      root: union(
        lib.seed,
        argpStandalone(),
        tree({ "/test/greet.c": host(new URL("./greet.c", import.meta.url)) }),
      ),
      env: lib.BUILD_ENV,
      argv: [
        "sh",
        "-ec",
        `cc -Wall -Wextra -Werror -o /tmp/greet /test/greet.c -largp
/tmp/greet --shout -n 2 world >/out
/tmp/greet --help >>/out
! /tmp/greet 2>>/out`,
      ],
    }),
    options,
  );
  assert.equal(
    await (await output.read()).text(),
    `HELLO WORLD
HELLO WORLD
Usage: greet [OPTION...] NAME
Greet somebody.

  -n, --times=COUNT          Greet COUNT times
  -s, --shout                Use capitals
  -?, --help                 Give this help list
      --usage                Give a short usage message

Mandatory or optional arguments to long options are also mandatory or optional
for any corresponding short options.
Usage: greet [OPTION...] NAME
Try \`greet --help' or \`greet --usage' for more information.
`,
  );
});
