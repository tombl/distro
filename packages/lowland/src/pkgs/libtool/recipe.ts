// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// For autoreconf: libtoolize, and the macros and script a project gets from it.
export default /* @__PURE__ */ lib.pkg(
  ({ autoconf = pkgs.autoconf(), automake = pkgs.automake() }) => ({
    name: "libtool",
    version: pin.version,
    description: "Build libraries the same way on every system",
    license:
      "GPL-2.0-or-later WITH Libtool-exception AND LGPL-2.0-or-later AND GFDL-1.3-no-invariants-or-later",
    src: lib.source(pin),
    buildDeps: [automake],
    runtimeDeps: [autoconf, automake],
    // libltdl, which opens libraries at run time.
    outputs: { dev: true },
    cache: lib.ccache(),
    build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
  }),
);
