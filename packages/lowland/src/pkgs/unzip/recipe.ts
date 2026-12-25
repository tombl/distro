// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Upstream's configure tests for functions without declaring them, which Clang
// rejects, so it finds none. These are the answers it should have given.
// zipgrep needs a shell and grep, which this package doesn't depend on.
// unzipsfx can't work: a WebAssembly module with an archive added isn't valid.
export default /* @__PURE__ */ lib.pkg(({ bzip2 = pkgs.bzip2() }) => ({
  name: "unzip",
  version: pin.version,
  description: "List, test and extract .zip archives",
  license: "Info-ZIP",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin),
  buildDeps: [bzip2.dev],
  build: `
    make -f unix/Makefile -j"$CORES" unzip funzip CC=cc LD=cc LF2= FL2= L_BZ2=-lbz2 \\
      CF="-O2 -I. -DUNIX -DHAVE_DIRENT_H -DHAVE_TERMIOS_H -DNO_LCHMOD -DLARGE_FILE_SUPPORT \\
        -DUNICODE_SUPPORT -DUNICODE_WCHAR -DUTF8_MAYBE_NATIVE -D_MBCS -DUSE_BZIP2"
    install -Dm755 -t "$out/usr/bin" unzip funzip
    ln -s unzip "$out/usr/bin/zipinfo"
    install -Dm644 -t "$out/usr/share/man/man1" man/unzip.1 man/funzip.1 man/zipinfo.1
  `,
}));
