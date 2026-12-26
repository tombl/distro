// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, so everything installed is for building against.
export default /* @__PURE__ */ lib.pkg(({ libgpgError = pkgs.libgpgError() }) => ({
  name: "libassuan",
  version: pin.version,
  description: "Library for the protocol between the parts of GnuPG",
  license: "LGPL-2.1-or-later",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/clone-spawn.patch", import.meta.url))],
  }),
  buildDeps: [libgpgError],
  // Its header includes gpg-error.h.
  runtimeDeps: [libgpgError],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-doc
    make -j"$CORES" SUBDIRS="m4 src"
    make SUBDIRS="m4 src" DESTDIR="$out" install
  `,
}));
