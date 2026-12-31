// SPDX-License-Identifier: MIT

import test from "node:test";
import { library } from "../../../../test/pkgs/library.ts";
import { oniguruma } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("Oniguruma passes all eight upstream tests", async (t) => {
  const { check } = await library(t, oniguruma(), pin);
  for (const name of [
    "test_utf8",
    "test_syntax",
    "test_options",
    "testc",
    "testp",
    "testu",
    "test_regset",
    "test_back",
  ])
    await check(["-Wno-invalid-source-encoding", `/src/test/${name}.c`]);
});
