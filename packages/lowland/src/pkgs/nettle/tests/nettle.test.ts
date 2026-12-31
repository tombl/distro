// SPDX-License-Identifier: MIT

import test from "node:test";
import { library } from "../../../../test/pkgs/library.ts";
import { nettle } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("Nettle and Hogweed check hash and signature vectors", async (t) => {
  const { check } = await library(t, nettle(), pin, "hogweed");
  for (const name of ["sha256", "ed25519"])
    await check([
      "-DWITH_HOGWEED=1",
      "-DHAVE_GETLINE=1",
      // testutils.h expects these annotations from the private config.h.
      "-DPRINTF_STYLE(f,a)=",
      "-DNORETURN=",
      "-DUNUSED=",
      "-I/usr/include/nettle",
      "-I/src",
      "/src/testsuite/testutils.c",
      `/src/testsuite/${name}-test.c`,
    ]);
});
