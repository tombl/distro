// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ libogg = pkgs.libogg() }) => ({
  name: "libvorbis",
  version: pin.version,
  description: "Encode and decode Vorbis audio",
  license: "BSD-3-Clause",
  src: lib.source(pin),
  buildDeps: [libogg],
  runtimeDeps: [libogg],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
