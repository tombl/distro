// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(
  ({
    zlib = pkgs.zlib(),
    bzip2 = pkgs.bzip2(),
    xz = pkgs.xz(),
    zstd = pkgs.zstd(),
    openssl = pkgs.openssl(),
  }) => ({
    name: "libarchive",
    version: pin.version,
    description: "Library and commands for tar, zip, cpio, ISO 9660 and other archives",
    license: "BSD-2-Clause AND BSD-3-Clause",
    src: lib.source(pin),
    buildDeps: [zlib, bzip2.dev, xz, zstd.dev, openssl.dev],
    outputs: { dev: { runtimeDeps: [zlib, bzip2.dev, xz, zstd.dev, openssl.dev] } },
    cache: lib.ccache(),
    // As for xz, whose library takes about 680 MiB to compress at level 9.
    maxMemory: 1024 ** 3,
    build: `
    ./configure --prefix=/usr --disable-shared --without-xml2 --without-expat
    make -j"$CORES"
    make DESTDIR="$out" install
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
  }),
);
