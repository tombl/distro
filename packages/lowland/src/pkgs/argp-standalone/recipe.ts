// SPDX-License-Identifier: MIT

import { file, tree } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The source has no configure script, and Meson, the other way to build it, is
// written in Python. These are their answers for musl.
const config = `
#define _GNU_SOURCE 1
#define HAVE_ALLOCA_H 1
#define HAVE_LIMITS_H 1
#define HAVE_MALLOC_H 1
#define HAVE_UNISTD_H 1
#define HAVE_MEMPCPY 1
#define HAVE_STRCASECMP 1
#define HAVE_STRCHRNUL 1
#define HAVE_STRNDUP 1
#define HAVE_FLOCKFILE 1
#define HAVE_FUNLOCKFILE 1
#define HAVE_DECL_PROGRAM_INVOCATION_NAME 1
#define HAVE_DECL_PROGRAM_INVOCATION_SHORT_NAME 1
#define UNUSED __attribute__((__unused__))
`;

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "argp-standalone",
  version: pin.version,
  description: "Parse command lines with glibc's argp",
  license: "LGPL-2.1-or-later",
  src: tree({ "/": lib.source(pin), "/config.h": file(config) }),
  build: `
    for part in ba eexst fmtstream help parse pv pvh; do
      cc -O2 -Wall -fgnu89-inline -DHAVE_CONFIG_H -I. -c argp-$part.c
    done
    ar rcs libargp.a argp-*.o
    install -Dm644 libargp.a "$out/usr/lib/libargp.a"
    install -Dm644 argp.h "$out/usr/include/argp.h"
  `,
}));
