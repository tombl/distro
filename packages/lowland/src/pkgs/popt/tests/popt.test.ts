// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { library } from "../../../../test/pkgs/library.ts";
import { popt } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("popt invokes option callbacks and stops at --", async (t) => {
  const { check } = await library(t, popt(), pin);
  const output = await check(
    ["-DHAVE_STPCPY", "-I/src/src", "/src/tests/test1.c"],
    ["--arg1", "--cb", "bar", "--", "--arg2"],
  );
  assert.equal(output, "callback: c sampledata bar arg1: 1 arg2: (none) rest: --arg2\n");
});
