// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "sed",
  version: pin.version,
  description: "Edit text as it streams by",
  // The Info manual is under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin),
  cache: lib.ccache(),
  // SUBDIRS leaves out gnulib's own tests, which need mmap(). Without perl,
  // make would replace the manual page with a stub.
  build: `
    ./configure --prefix=/usr --disable-nls
    make -j"$CORES" SUBDIRS=. dist_man_MANS=
    make DESTDIR="$out" SUBDIRS=. dist_man_MANS= install
    install -Dm644 doc/sed.1 "$out/usr/share/man/man1/sed.1"
  `,
}));
