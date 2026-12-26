// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ libmd = pkgs.libmd() }) => ({
  name: "libbsd",
  version: pin.version,
  description: "Utility functions from BSD systems",
  license:
    "BSD-3-Clause AND BSD-2-Clause AND ISC AND MIT AND Beerware AND LicenseRef-Public-Domain",
  src: lib.source(pin, {
    patches: [
      host(new URL("./patches/arc4random-no-mmap.patch", import.meta.url)),
      host(new URL("./patches/nlist-elf-only.patch", import.meta.url)),
    ],
  }),
  buildDeps: [libmd],
  // Its MD5 functions are libmd's.
  runtimeDeps: [libmd],
  cache: lib.ccache(),
  // Installing writes a linker script that names the shared library, which
  // isn't there.
  build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" TRANSPARENT_LIBMD_DEPENDS= install
    rm "$out/usr/lib/libbsd.so"
  `,
}));
