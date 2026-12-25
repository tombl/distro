// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "xz",
  version: pin.version,
  description: "Compress and decompress .xz and .lzma files",
  // xzgrep and the other scripts are under the GPL.
  license: "0BSD AND GPL-2.0-or-later",
  runtimeDeps: [busybox],
  apk: { replaces: ["busybox"] },
  src: lib.source(pin, {
    patches: [host(new URL("./patches/wasm-sigmask.patch", import.meta.url))],
  }),
  outputs: { dev: true },
  // A thread at -9 takes about 1,250 MiB. At lower levels, xz starts as many
  // threads as fit in 1,400 MiB.
  maxMemory: 2 * 1024 ** 3,
  // The sandboxes need system calls the kernel lacks. Alpine leaves out the
  // documents too. The manual pages aren't among them.
  build: `
    ./configure --prefix=/usr --disable-shared --disable-nls --disable-sandbox --disable-doc
    make -j"$CORES"
    make DESTDIR="$out" install
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
}));
