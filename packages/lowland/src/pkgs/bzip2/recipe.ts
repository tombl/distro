// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The bzgrep, bzdiff and bzmore wrappers need tools this package doesn't
// depend on, so only the programs are installed.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "bzip2",
  version: pin.version,
  description: "Compress and decompress .bz2 files",
  license: "bzip2-1.0.6",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin),
  outputs: { dev: true },
  // bzip2recover prints 64-bit numbers with %Lu, which only glibc accepts, and
  // stops at the first one elsewhere.
  build: `
    sed -i 's/"%Lu"/"%llu"/' bzip2recover.c
    grep -q '"%llu"' bzip2recover.c
    make -j"$CORES" CC=cc CFLAGS="-Wall -O2 -D_FILE_OFFSET_BITS=64" bzip2 bzip2recover
    install -Dm755 bzip2 "$out/usr/bin/bzip2"
    install -Dm755 bzip2recover "$out/usr/bin/bzip2recover"
    ln -s bzip2 "$out/usr/bin/bunzip2"
    ln -s bzip2 "$out/usr/bin/bzcat"
    install -Dm644 bzip2.1 "$out/usr/share/man/man1/bzip2.1"
    install -Dm644 libbz2.a "$dev/usr/lib/libbz2.a"
    install -Dm644 bzlib.h "$dev/usr/include/bzlib.h"
  `,
}));
