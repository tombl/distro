// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "tree",
  version: pin.version,
  description: "List directories as a tree",
  license: "GPL-2.0-or-later",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin),
  build: `
    make -j"$CORES" CC=cc CFLAGS="-O2 -std=c11"
    make DESTDIR="$out/usr/bin" MANDIR="$out/usr/share/man" install
  `,
}));
