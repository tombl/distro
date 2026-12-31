// SPDX-License-Identifier: MIT

import test from "node:test";
import { library } from "../../../../test/pkgs/library.ts";
import { yaml } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("YAML version and UTF-8 and UTF-16 reader tests", async (t) => {
  const { check } = await library(t, yaml(), pin, "yaml-0.1");
  for (const name of ["version", "reader"]) await check([`/src/tests/test-${name}.c`]);
});
