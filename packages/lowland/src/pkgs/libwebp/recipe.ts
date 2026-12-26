// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(
  ({ zlib = pkgs.zlib(), libpng = pkgs.libpng(), libjpegTurbo = pkgs.libjpegTurbo() }) => ({
    name: "libwebp",
    version: pin.version,
    description: "WebP image library and commands",
    license: "BSD-3-Clause",
    src: lib.source(pin),
    // For what cwebp reads and dwebp writes. The library needs none of them.
    buildDeps: [zlib, libpng, libjpegTurbo.dev],
    outputs: { dev: true },
    cache: lib.ccache(),
    // Its libraries for making animations and for taking them apart are on already.
    build: `
    ./configure --prefix=/usr --enable-libwebpdecoder
    make -j"$CORES"
    make DESTDIR="$out" install
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
  }),
);
