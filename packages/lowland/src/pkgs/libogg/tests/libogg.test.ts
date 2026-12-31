// SPDX-License-Identifier: MIT

import test from "node:test";
import { library } from "../../../../test/pkgs/library.ts";
import { libogg } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("Ogg bit packing and stream framing", async (t) => {
  const { check } = await library(t, libogg(), pin, "ogg");
  for (const name of ["bitwise", "framing"]) await check(["-D_V_SELFTEST", `/src/src/${name}.c`]);
});
