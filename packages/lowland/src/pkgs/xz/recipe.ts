// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "xz",
  version: pin.version,
  license: "GPL-2.0-or-later AND LGPL-2.1-or-later AND 0BSD",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin, {
    patches: [host(new URL("./patches/wasm-sigmask.patch", import.meta.url))],
  }),
  // Compressing at -8 takes about 370 MiB and at -9 about 680 MiB.
  maxMemory: 1024 ** 3,
  // The sandboxes need system calls the kernel lacks.
  build: `
    ./configure --prefix=/usr --disable-shared --disable-nls --disable-threads \\
      --disable-sandbox --disable-doc --disable-scripts
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
