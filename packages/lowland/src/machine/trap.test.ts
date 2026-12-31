// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compile_wat } from "../../test/helpers.ts";
import { trap } from "./trap.ts";

test("the trap module is what its comment says", () => {
  const text = readFileSync(new URL("trap.ts", import.meta.url), "utf8");
  const [source] = /\(module .*\)/.exec(text)!;
  assert.deepEqual(trap, compile_wat(source!));
});
