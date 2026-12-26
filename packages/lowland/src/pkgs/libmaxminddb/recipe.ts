// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The library in `dev`, and the mmdblookup command.
export default /* @__PURE__ */ lib.pkg(({ pkgconf = pkgs.pkgconf() }) => ({
  name: "libmaxminddb",
  version: pin.version,
  description: "Look up IP addresses in MaxMind databases, such as GeoIP2",
  license: "Apache-2.0",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/no-mmap.patch", import.meta.url))],
  }),
  // configure stops without it, to find where its own .pc file goes.
  buildDeps: [pkgconf],
  outputs: { dev: true },
  cache: lib.ccache(),
  // An open database takes as much memory as its file.
  maxMemory: 1024 ** 3,
  build: `
    ./configure --prefix=/usr --disable-tests
    make -j"$CORES"
    make DESTDIR="$out" install
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
}));
