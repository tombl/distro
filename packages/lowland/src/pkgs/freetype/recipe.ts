// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, like zlib. HarfBuzz and Brotli, for hinting complex scripts and
// WOFF2 fonts, aren't packaged.
export default /* @__PURE__ */ lib.pkg(
  ({
    zlib = pkgs.zlib(),
    bzip2 = pkgs.bzip2(),
    libpng = pkgs.libpng(),
    pkgconf = pkgs.pkgconf(),
  }) => ({
    name: "freetype",
    version: pin.version,
    description: "Library for drawing fonts",
    license: "FTL OR GPL-2.0-or-later",
    src: lib.source(pin),
    buildDeps: [zlib, bzip2.dev, libpng, pkgconf],
    runtimeDeps: [zlib, bzip2.dev, libpng],
    cache: lib.ccache(),
    build: `
    ./configure --prefix=/usr --disable-shared --with-harfbuzz=no --with-brotli=no \\
      --enable-freetype-config
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
  }),
);
