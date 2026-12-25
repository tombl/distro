// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "xz",
  version: pin.version,
  description: "Compress and decompress .xz and .lzma files",
  // Only the scripts, which are left out, are under the GPL.
  license: "0BSD",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin, {
    patches: [host(new URL("./patches/wasm-sigmask.patch", import.meta.url))],
  }),
  outputs: { dev: true },
  // Compressing at -8 takes about 370 MiB and at -9 about 680 MiB.
  maxMemory: 1024 ** 3,
  // The sandboxes need system calls the kernel lacks.
  build: `
    ./configure --prefix=/usr --disable-shared --disable-nls --disable-threads \\
      --disable-sandbox --disable-doc --disable-scripts
    make -j"$CORES"
    make DESTDIR="$out" install
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
}));
