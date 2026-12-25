// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Upstream makes no releases. Its stable branch is what distributions ship,
// and the version is x264's API number.
//
// x264 has no WebAssembly assembly, so Clang vectorises its C code. Its
// configure turns that off.
export default /* @__PURE__ */ lib.pkg(({ bash = pkgs.bash() }) => ({
  name: "x264",
  version: pin.version,
  description: "H.264 video encoder library",
  license: "GPL-2.0-or-later",
  src: lib.source(pin),
  // configure is a Bash script.
  buildDeps: [bash],
  cache: lib.ccache(),
  env: { CC: "cc", CFLAGS: "-O3 -msimd128" },
  build: `
    ./configure --host=wasm32-unknown-linux-musl --prefix=/usr --enable-static \\
      --disable-cli --disable-asm
    sed -i 's/ -fno-tree-vectorize//' config.mak
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
