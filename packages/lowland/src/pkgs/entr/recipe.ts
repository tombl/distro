// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const patches = /* @__PURE__ */ [
  host(new URL("./patches/posix-spawn.patch", import.meta.url)),
];

// It needs a kernel with inotify.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "entr",
  version: pin.version,
  description: "Run a command when files change",
  license: "ISC",
  src: lib.source(pin, { patches }),
  build: `
    ./configure
    make -j"$CORES" CFLAGS=-O2
    make DESTDIR="$out" PREFIX=/usr install
  `,
}));
