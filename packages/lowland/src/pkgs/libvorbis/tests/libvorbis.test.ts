// SPDX-License-Identifier: MIT

import test from "node:test";
import { library } from "../../../../test/pkgs/library.ts";
import { libvorbis } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("Vorbis encoding and decoding at different sample rates, qualities and channel counts", async (t) => {
  const { check } = await library(t, libvorbis(), pin, "vorbisenc");
  await check(["-D_V_SELFTEST", "/src/lib/sharedbook.c"]);
  await check(["/src/test/test.c", "/src/test/util.c", "/src/test/write_read.c"]);
});
