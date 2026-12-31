// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Upstream's configure tests for functions without declaring them, which Clang
// rejects, so it finds none. These are the answers it should have given.
export default /* @__PURE__ */ lib.pkg(({ bzip2 = pkgs.bzip2() }) => ({
  name: "zip",
  version: pin.version,
  description: "Make and change .zip archives",
  license: "Info-ZIP",
  src: lib.source(pin),
  buildDeps: [bzip2.dev],
  build: `
    make -f unix/Makefile -j"$CORES" zips CC=cc LFLAGS2=-lbz2 OCRCU8=crc32_.o OCRCTB= \\
      CFLAGS="-O2 -I. -DUNIX -DHAVE_DIRENT_H -DHAVE_TERMIOS_H -DUIDGID_NOT_16BIT \\
        -DLARGE_FILE_SUPPORT -DUNICODE_SUPPORT -DBZIP2_SUPPORT"
    make -f unix/Makefile install prefix="$out/usr" MANDIR="$out/usr/share/man/man1"
  `,
}));
