// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "bzip2",
  version: pin.version,
  description: "Compress and decompress .bz2 files",
  license: "bzip2-1.0.6",
  apk: { revision: 1, replaces: ["busybox"] },
  src: lib.source(pin),
  outputs: { dev: true },
  // bzgrep, bzmore and bzdiff are shell scripts.
  runtimeDeps: [busybox],
  // bzip2recover prints 64-bit numbers with %Lu, which only glibc accepts, and
  // stops at the first one elsewhere. `make install` makes links to where it
  // installed, not to where the package goes.
  build: `
    sed -i 's/"%Lu"/"%llu"/' bzip2recover.c
    grep -q '"%llu"' bzip2recover.c
    make -j"$CORES" CC=cc CFLAGS="-Wall -O2 -D_FILE_OFFSET_BITS=64" bzip2 bzip2recover
    install -Dm755 bzip2 "$out/usr/bin/bzip2"
    install -Dm755 bzip2recover "$out/usr/bin/bzip2recover"
    ln -s bzip2 "$out/usr/bin/bunzip2"
    ln -s bzip2 "$out/usr/bin/bzcat"
    install -m755 bzgrep bzmore bzdiff "$out/usr/bin/"
    ln -s bzgrep "$out/usr/bin/bzegrep"
    ln -s bzgrep "$out/usr/bin/bzfgrep"
    ln -s bzmore "$out/usr/bin/bzless"
    ln -s bzdiff "$out/usr/bin/bzcmp"
    mkdir -p "$out/usr/share/man/man1"
    install -m644 bz*.1 "$out/usr/share/man/man1/"
    install -Dm644 libbz2.a "$dev/usr/lib/libbz2.a"
    install -Dm644 bzlib.h "$dev/usr/include/bzlib.h"
  `,
}));
