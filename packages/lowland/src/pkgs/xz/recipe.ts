// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { patched, pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const xz = pkg(() => ({
  name: "xz",
  version: pin.version,
  description: "Compress and decompress .xz and .lzma files",
  // Only the scripts, which are left out, are under the GPL.
  license: "0BSD",
  replaces: ["busybox"],
  source: patched(source(pin), [file(new URL("./patches/wasm-sigmask.patch", import.meta.url))]),
  // Compressing at -8 takes about 370 MiB, and at -9 about 680 MiB.
  maxMemory: 1024 ** 3,
  // The sandboxes need system calls that the kernel lacks.
  build: `
    ./configure --prefix=/ --disable-shared --disable-nls --disable-threads --disable-sandbox \\
      --disable-doc --disable-scripts
    make -j$(nproc)
    make DESTDIR=/out install
  `,
}));
