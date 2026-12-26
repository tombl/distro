// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The magick command, with its other names, for PNG, JPEG, WebP and the formats
// ImageMagick reads and writes by itself. It draws text with a font file you
// name: there are none in the package. bzip2, xz and Zstandard would only
// compress its own MIFF files.
//
// Only the command: the libraries, those for C++ and the manual, which is
// also at imagemagick.org, are left out.
//
// Without execvp() it starts delegates, the programs it uses for other
// formats, through system() instead of fork().
export default /* @__PURE__ */ lib.pkg(
  ({
    pkgconf = pkgs.pkgconf(),
    zlib = pkgs.zlib(),
    libpng = pkgs.libpng(),
    libjpegTurbo = pkgs.libjpegTurbo(),
    libwebp = pkgs.libwebp(),
    freetype = pkgs.freetype(),
  }) => ({
    name: "imagemagick",
    version: pin.version,
    description: "Convert, edit and compose images",
    license: "ImageMagick",
    src: lib.source(pin),
    buildDeps: [pkgconf, zlib, libpng, libjpegTurbo.dev, libwebp.dev, freetype],
    cache: lib.ccache(),
    // A 100-megapixel image takes 1.6 GB: 16 bytes for each pixel.
    maxMemory: 2 * 1024 ** 3,
    // --static also names the libraries that libwebp and FreeType need.
    build: `
    ./configure --prefix=/usr --without-magick-plus-plus --disable-docs \\
      ac_cv_func_execvp=no \\
      PKG_CONFIG="/usr/bin/pkg-config --static" CFLAGS="-O2 -msimd128"
    make -j"$CORES"
    make DESTDIR="$out" install
    rm -r "$out/usr/include" "$out/usr/lib/"*.a "$out/usr/lib/"*.la \\
      "$out/usr/lib/pkgconfig" "$out/usr/bin/"*-config
  `,
  }),
);
