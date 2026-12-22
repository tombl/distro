// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// pkg-config without GLib. The compiler already searches /usr/include and
// /usr/lib, so flags naming them are left out.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "pkgconf",
  version: pin.version,
  license: "ISC",
  apk: { description: "Look up compiler and linker flags for libraries" },
  src: lib.source(pin),
  build: `
    ./configure --prefix=/usr --disable-shared \
      --with-pkg-config-dir=/usr/lib/pkgconfig:/usr/share/pkgconfig \
      --with-system-includedir=/usr/include --with-system-libdir=/usr/lib
    make -j"$CORES" pkgconf
    install -Dm755 pkgconf "$out/usr/bin/pkgconf"
    ln -s pkgconf "$out/usr/bin/pkg-config"
    install -Dm644 man/pkgconf.1 "$out/usr/share/man/man1/pkgconf.1"
    install -Dm644 man/pc.5 "$out/usr/share/man/man5/pc.5"
  `,
}));
