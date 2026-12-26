// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, exec, host, tree, union } from "../../../build/index.ts";
import { lib, libmd } from "../../index.ts";

test("a program digests strings and files", async (t) => {
  const { options } = await fixture(t);
  const output = await build(
    exec({
      label: "libmd-test",
      root: union(
        lib.seed,
        libmd(),
        tree({ "/test/digest.c": host(new URL("./digest.c", import.meta.url)) }),
      ),
      env: lib.BUILD_ENV,
      argv: [
        "sh",
        "-ec",
        `cc -Wall -Wextra -Werror -o /tmp/digest /test/digest.c -lmd
printf abc >/tmp/abc
/tmp/digest /tmp/abc >/out`,
      ],
    }),
    options,
  );
  assert.equal(
    await (await output.read()).text(),
    `900150983cd24fb0d6963f7d28e17f72
a9993e364706816aba3e25717850c26c9cd0d89d
ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
`,
  );
});
