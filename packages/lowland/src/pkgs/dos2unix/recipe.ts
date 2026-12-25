// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "dos2unix",
  version: pin.version,
  description: "Convert line endings between DOS, Mac and Unix",
  license: "BSD-2-Clause",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin),
  // The rest of "install" is translations, and the manual in other formats.
  build: `
    make -j"$CORES" CC=cc ENABLE_NLS= DESTDIR="$out" install-bin
    install -Dm644 man/man1/dos2unix.1 "$out/usr/share/man/man1/dos2unix.1"
    for name in unix2dos mac2unix unix2mac; do
      ln -s dos2unix.1 "$out/usr/share/man/man1/$name.1"
    done
  `,
}));
