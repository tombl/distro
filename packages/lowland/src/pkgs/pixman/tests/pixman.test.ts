// SPDX-License-Identifier: MIT

import test from "node:test";
import { library } from "../../../../test/pkgs/library.ts";
import { pixman } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("Pixman pixel formats and alpha maps", async (t) => {
  const { check } = await library(t, pixman(), pin, "pixman-1");
  for (const name of ["fetch-test", "alphamap"])
    await check([
      "-DPACKAGE=pixman",
      "-DTLS=_Thread_local",
      "-I/src/pixman",
      "-I/src/test/utils",
      "/src/test/utils/utils.c",
      "/src/test/utils/utils-prng.c",
      `/src/test/${name}.c`,
    ]);
});
