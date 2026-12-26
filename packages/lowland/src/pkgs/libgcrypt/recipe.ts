// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, so everything installed is for building against. Its tests call
// fork(), and are left out.
export default /* @__PURE__ */ lib.pkg(({ libgpgError = pkgs.libgpgError() }) => ({
  name: "libgcrypt",
  version: pin.version,
  description: "Cryptographic library of GnuPG",
  license: "LGPL-2.1-or-later AND GPL-2.0-or-later",
  src: lib.source(pin),
  buildDeps: [libgpgError],
  // Its header includes gpg-error.h.
  runtimeDeps: [libgpgError],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-doc --disable-asm
    make -j"$CORES" SUBDIRS="compat mpi cipher random src"
    make SUBDIRS="compat mpi cipher random src" DESTDIR="$out" install
  `,
}));
