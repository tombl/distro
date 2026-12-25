// SPDX-License-Identifier: MIT

import { pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The bzgrep, bzdiff and bzmore scripts are left out: they need tools this package doesn't
// depend on.
export const bzip2 = pkg(() => ({
  name: "bzip2",
  version: pin.version,
  description: "Compress and decompress .bz2 files",
  license: "bzip2-1.0.6",
  replaces: ["busybox"],
  source: source(pin),
  // CFLAGS leaves out -g, which makes the programs twice the size.
  build: `
    make -j$(nproc) CC=cc AR=ar RANLIB=ranlib CFLAGS="-Wall -O2 -D_FILE_OFFSET_BITS=64" \\
      bzip2 bzip2recover
    install -Dm755 bzip2 /out/bin/bzip2
    install -Dm755 bzip2recover /out/bin/bzip2recover
    ln -s bzip2 /out/bin/bunzip2
    ln -s bzip2 /out/bin/bzcat
    install -Dm644 libbz2.a /out/lib/libbz2.a
    install -Dm644 bzlib.h /out/include/bzlib.h
    install -Dm644 bzip2.1 /out/share/man/man1/bzip2.1
  `,
}));
