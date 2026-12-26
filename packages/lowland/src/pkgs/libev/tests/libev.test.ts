// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, exec, host, tree, union } from "../../../build/index.ts";
import { lib, libev } from "../../index.ts";

test("a program waits for timers, pipes, signals, files and children", async (t) => {
  const { options } = await fixture(t);
  const output = await build(
    exec({
      label: "libev-test",
      root: union(
        lib.seed,
        libev(),
        tree({ "/test/loop.c": host(new URL("./loop.c", import.meta.url)) }),
      ),
      env: lib.BUILD_ENV,
      argv: [
        "sh",
        "-ec",
        `cc -Wall -Wextra -Werror -o /tmp/loop /test/loop.c -lev -lm
/tmp/loop >/out`,
      ],
    }),
    options,
  );
  assert.equal(
    await (await output.read()).text(),
    `timer
signal 10
child exited 3
pipe hello
file 5 bytes
done
`,
  );
});
