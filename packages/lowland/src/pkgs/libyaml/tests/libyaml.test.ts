// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, exec, host, tree, union } from "../../../build/index.ts";
import { lib, libyaml } from "../../index.ts";

test("a program links the static library and parses a document", async (t) => {
  const { options } = await fixture(t);
  const output = await build(
    exec({
      label: "libyaml-scalars",
      root: union(
        lib.seed,
        libyaml(),
        tree({ "/test/scalars.c": host(new URL("./scalars.c", import.meta.url)) }),
      ),
      env: lib.BUILD_ENV,
      argv: [
        "sh",
        "-ec",
        `cc -Wall -Wextra -Werror -o /tmp/scalars /test/scalars.c -lyaml
printf 'a: [1, "\\\\u00e9"]\\nb: |\\n  two\\n  lines\\n' | /tmp/scalars >/out`,
      ],
    }),
    options,
  );
  assert.equal(await (await output.read()).text(), "a\n1\né\nb\ntwo\nlines\n\n");
});
