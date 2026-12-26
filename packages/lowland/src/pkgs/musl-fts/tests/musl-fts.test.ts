// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, exec, host, tree, union } from "../../../build/index.ts";
import { lib, muslFts } from "../../index.ts";

test("a program walks a tree in order", async (t) => {
  const { options } = await fixture(t);
  const output = await build(
    exec({
      label: "musl-fts-test",
      root: union(
        lib.seed,
        muslFts(),
        tree({ "/test/walk.c": host(new URL("./walk.c", import.meta.url)) }),
      ),
      env: lib.BUILD_ENV,
      argv: [
        "sh",
        "-ec",
        `cc -Wall -Wextra -Werror -o /tmp/walk /test/walk.c -lfts
mkdir -p /tmp/tree/a /tmp/tree/b
echo hi >/tmp/tree/a/file
ln -s ../a /tmp/tree/b/link
cd /tmp
/tmp/walk tree >/out`,
      ],
    }),
    options,
  );
  assert.equal(
    await (await output.read()).text(),
    `tree directory
tree/a directory
tree/a/file 3 bytes
tree/b directory
tree/b/link link
`,
  );
});
