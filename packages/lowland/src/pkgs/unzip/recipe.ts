// SPDX-License-Identifier: MIT

import { fetch, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Info-ZIP's last release is from 2009, so this has the patches of Debian's
// unzip 6.0-32, which fix its security bugs. The one that puts Debian's name in
// the program is left out.
//
// Upstream's configure tests for functions without declaring them, which Clang
// rejects, so it finds none. These are the answers it should have given.
// zipgrep needs a shell and grep, which this package doesn't depend on.
// unzipsfx can't work: a WebAssembly module with an archive added isn't valid.
//
// The last two lines of flags are what Alpine and Debian choose.
export default /* @__PURE__ */ lib.pkg(({ bzip2 = pkgs.bzip2(), patch = pkgs.patch() }) => ({
  name: "unzip",
  version: pin.version,
  description: "List, test and extract .zip archives",
  license: "Info-ZIP",
  apk: { replaces: ["busybox"] },
  src: tree({
    "/": lib.source(pin),
    "/debian": lib.unpack(fetch(pin.debian.url, pin.debian.integrity)),
  }),
  buildDeps: [bzip2.dev, patch],
  build: `
    for name in $(grep -v this-is-debian-unzip debian/patches/series); do
      patch -p1 <debian/patches/$name
    done
    make -f unix/Makefile -j"$CORES" unzip funzip CC=cc LD=cc LF2= FL2= L_BZ2=-lbz2 \\
      CF="-O2 -I. -DUNIX -DHAVE_DIRENT_H -DHAVE_TERMIOS_H -DNO_LCHMOD -D_MBCS \\
        -DLARGE_FILE_SUPPORT -DUNICODE_SUPPORT -DUNICODE_WCHAR -DUTF8_MAYBE_NATIVE -DUSE_BZIP2 \\
        -DACORN_FTYPE_NFS -DWILD_STOP_AT_DIR -DDATE_FORMAT=DF_YMD -DIZ_HAVE_UXUIDGID -DNOMEMCPY \\
        -DNO_WORKING_ISPRINT"
    install -Dm755 -t "$out/usr/bin" unzip funzip
    ln -s unzip "$out/usr/bin/zipinfo"
    install -Dm644 -t "$out/usr/share/man/man1" man/unzip.1 man/funzip.1 man/zipinfo.1
  `,
}));
