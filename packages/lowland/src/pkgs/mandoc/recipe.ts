// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patches start the pager with clone(), and read files instead of mapping
// them.
export default /* @__PURE__ */ lib.pkg(({ zlib = pkgs.zlib(), less = pkgs.less() }) => ({
  name: "mandoc",
  version: pin.version,
  description: "Shows, searches and converts manual pages",
  // The compat_*.c for functions that musl has are not used.
  license: "ISC AND BSD-2-Clause",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin, {
    patches: [
      host(new URL("./patches/clone-pager.patch", import.meta.url)),
      host(new URL("./patches/read-files.patch", import.meta.url)),
    ],
  }),
  buildDeps: [zlib],
  runtimeDeps: [less],
  cache: lib.ccache(),
  // configure looks for these on the machine that builds, which has no less.
  build: `
    cat >configure.local <<'END'
PREFIX=/usr
SBINDIR=/usr/bin
MANDIR=/usr/share/man
MANPATH_DEFAULT=/usr/share/man:/usr/local/share/man
OSNAME=Lowland
UTF8_LOCALE=C.UTF-8
BINM_PAGER=less
HAVE_LESS_T=1
LN="ln -sf"
CFLAGS="$CFLAGS"
END
    ./configure
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
