// SPDX-License-Identifier: MIT

import { file, tree } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The source has no configure script. config.h is its answers for musl.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "musl-fts",
  version: pin.version,
  description: "Walk directory trees with fts()",
  license: "BSD-3-Clause",
  src: tree({
    "/": lib.source(pin),
    "/config.h": file("#define HAVE_DECL_MAX 1\n#define HAVE_DIRFD 1\n"),
  }),
  build: `
    cc -O2 -Wall -I. -c fts.c
    ar rcs libfts.a fts.o
    install -Dm644 libfts.a "$out/usr/lib/libfts.a"
    install -Dm644 fts.h "$out/usr/include/fts.h"
    install -Dm644 fts.3 "$out/usr/share/man/man3/fts.3"
  `,
}));
