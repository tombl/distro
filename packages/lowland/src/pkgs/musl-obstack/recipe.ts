// SPDX-License-Identifier: MIT

import { file, tree } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The source has no configure script, but the code needs nothing from it.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "musl-obstack",
  version: pin.version,
  description: "Allocate many small objects with glibc's obstacks",
  license: "LGPL-2.1-or-later",
  src: tree({ "/": lib.source(pin), "/config.h": file("") }),
  build: `
    cc -O2 -Wall -I. -c obstack.c obstack_printf.c
    ar rcs libobstack.a obstack.o obstack_printf.o
    install -Dm644 libobstack.a "$out/usr/lib/libobstack.a"
    install -Dm644 obstack.h "$out/usr/include/obstack.h"
  `,
}));
