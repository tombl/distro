// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, exec, host, tree, union } from "../../../build/index.ts";
import { lib, cjson } from "../../index.ts";

test("a program links the static library and edits a document", async (t) => {
  const { options } = await fixture(t);
  const output = await build(
    exec({
      label: "cjson-test",
      root: union(
        lib.seed,
        cjson(),
        tree({ "/test/roundtrip.c": host(new URL("./roundtrip.c", import.meta.url)) }),
      ),
      env: lib.BUILD_ENV,
      argv: [
        "sh",
        "-ec",
        `cc -Wall -Wextra -Werror -o /tmp/roundtrip /test/roundtrip.c -lcjson -lm
/tmp/roundtrip >/out`,
      ],
    }),
    options,
  );
  assert.equal(await (await output.read()).text(), '{"name":"café","sizes":[1,2.5,null,true]}\n');
});
