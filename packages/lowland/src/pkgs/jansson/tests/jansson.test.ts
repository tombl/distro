// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { library } from "../../../../test/pkgs/library.ts";
import { jansson } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("Jansson C API suite", async (t) => {
  const { guest, check } = await library(t, jansson(), pin);
  const dir = "/src/test/suites/api";
  // test_dump.c needs one probe from the private build header.
  await guest.fs.writeTextFile("/tmp/jansson_private_config.h", "#define HAVE_UNISTD_H 1\n");
  let tested = 0;
  for await (const { name } of guest.fs.readDir(dir)) {
    if (!name.startsWith("test_") || !name.endsWith(".c")) continue;
    await check(["-I/tmp", `${dir}/${name}`]);
    tested++;
  }
  assert.ok(tested > 0);
});
