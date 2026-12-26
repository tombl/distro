// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ readline = pkgs.readline() }) => ({
  name: "gdbm",
  version: pin.version,
  description: "Database library that keeps keys and values in a file",
  license: "GPL-3.0-or-later",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/posix-spawn.patch", import.meta.url))],
  }),
  buildDeps: [readline],
  outputs: { dev: true },
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --enable-libgdbm-compat --disable-memory-mapped-io
    make -j"$CORES"
    make DESTDIR="$out" install
    mkdir -p "$dev/usr/share/man"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
    mv "$out/usr/share/man/man3" "$dev/usr/share/man/"
  `,
}));
