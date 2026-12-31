// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { build, exec, host, tree, union } from "../../../build/index.ts";
import { lib, zlib } from "../../index.ts";

test("a program links the static library and round-trips data", async (t) => {
  const { options } = await fixture(t);
  const installed = await build(zlib(), options);
  for (const path of [
    "/usr/include/zlib.h",
    "/usr/include/zconf.h",
    "/usr/lib/libz.a",
    "/usr/lib/pkgconfig/zlib.pc",
  ]) {
    assert.ok((await installed.read(path)).size > 0, path);
  }

  const output = await build(
    exec({
      label: "zlib-roundtrip",
      root: union(
        lib.seed,
        zlib(),
        tree({ "/test/roundtrip.c": host(new URL("./roundtrip.c", import.meta.url)) }),
      ),
      env: lib.BUILD_ENV,
      argv: [
        "sh",
        "-ec",
        `cc -Wall -Wextra -Werror -o /tmp/roundtrip /test/roundtrip.c -lz
/tmp/roundtrip >/out`,
      ],
    }),
    options,
  );
  assert.equal(await (await output.read()).text(), "zlib-roundtrip-ok version 1.3.1\n");
});
