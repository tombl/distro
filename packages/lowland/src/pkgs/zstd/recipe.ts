// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The command only: nothing links libzstd yet.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "zstd",
  version: pin.version,
  description: "Fast compression with the Zstandard format",
  license: "BSD-3-Clause OR GPL-2.0-only",
  src: lib.source(pin, { patches: [host(new URL("./patches/mmap.patch", import.meta.url))] }),
  cache: lib.ccache(),
  // Compressing large inputs takes about 280 MiB at -19 and 1.1 GiB at
  // --ultra -22, beyond the platform's default maximum.
  maxMemory: 2 * 1024 ** 3,
  build: `
    make -C programs -j"$CORES" HAVE_PTHREAD=0 zstd
    install -Dm755 programs/zstd "$out/usr/bin/zstd"
    ln -s zstd "$out/usr/bin/unzstd"
    ln -s zstd "$out/usr/bin/zstdcat"
  `,
}));
