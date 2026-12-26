// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, so everything installed is for building against.
export default /* @__PURE__ */ lib.pkg(({ libgpgError = pkgs.libgpgError() }) => ({
  name: "libksba",
  version: pin.version,
  description: "Library for X.509 certificates and CMS messages",
  license: "LGPL-3.0-or-later OR GPL-2.0-or-later",
  src: lib.source(pin),
  buildDeps: [libgpgError],
  // Its header includes gpg-error.h.
  runtimeDeps: [libgpgError],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-doc
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
