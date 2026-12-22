// SPDX-License-Identifier: MIT

import test from "node:test";
import { abi_check } from "../../agent/gen-abi-check.ts";
import { exec, file, tree } from "../../src/build/index.ts";
import { abi_checks } from "../../src/guest/abi.ts";
import { lib } from "../../src/pkgs/index.ts";
import { build } from "../build.ts";

// The compiler does the checking: the program is static assertions, about the
// headers and layouts that guest code is compiled with.
test("the guest protocol's constants and layouts are the C library's and kernel's", async () => {
  await build(
    exec({
      label: "guest ABI check",
      root: tree({ "/": lib.seed, "/abi-check.c": file(abi_check(abi_checks)) }),
      env: lib.BUILD_ENV,
      argv: ["cc", "-Wall", "-Wextra", "-Werror", "-c", "/abi-check.c", "-o", "/out"],
    }),
  );
});
