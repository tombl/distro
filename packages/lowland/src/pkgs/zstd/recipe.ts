// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { patched, pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Only the command.
export const zstd = pkg(() => ({
  name: "zstd",
  version: pin.version,
  description: "Fast compression with the Zstandard format",
  license: "BSD-3-Clause OR GPL-2.0-only",
  source: patched(source(pin), [file(new URL("./patches/mmap.patch", import.meta.url))]),
  // Compressing much data takes about 280 MiB at -19, and 1.1 GiB at --ultra -22.
  maxMemory: 2 * 1024 ** 3,
  build: `
    make -C programs -j$(nproc) HAVE_PTHREAD=0 zstd
    install -Dm755 programs/zstd /out/bin/zstd
    ln -s zstd /out/bin/unzstd
    ln -s zstd /out/bin/zstdcat
  `,
}));
