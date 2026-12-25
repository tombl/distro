// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The command and its database. libmagic is in `dev`, with zlib, which it
// needs. file -z doesn't look inside compressed files: that part is only
// compiled where there's a fork().
export default /* @__PURE__ */ lib.pkg(({ zlib = pkgs.zlib() }) => ({
  name: "file",
  version: pin.version,
  description: "Tell what kind of data a file holds",
  // COPYING is Ian Darwin's wording. Most files added since are plain BSD.
  license: "BSD-2-Clause-Darwin AND BSD-2-Clause",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin),
  buildDeps: [zlib],
  outputs: { dev: { runtimeDeps: [zlib] } },
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared --enable-static --disable-libseccomp
    make -j"$CORES"
    make DESTDIR="$out" install
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
}));
