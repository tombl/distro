// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ zlib = pkgs.zlib(), pkgconf = pkgs.pkgconf() }) => ({
  name: "libxml2",
  version: pin.version,
  description: "Library and commands for reading, checking and querying XML",
  license: "MIT",
  src: lib.source(pin),
  buildDeps: [zlib, pkgconf],
  outputs: { dev: { runtimeDeps: [zlib] } },
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared --without-python --without-modules --with-zlib
    make -j"$CORES"
    make DESTDIR="$out" install
    mkdir -p "$dev/usr/bin"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
    mv "$out/usr/bin/xml2-config" "$dev/usr/bin/"
  `,
}));
