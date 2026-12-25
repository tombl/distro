// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// libvpx has no WebAssembly kernels, so Clang vectorises its C code.
export default /* @__PURE__ */ lib.pkg(({ perl = pkgs.perl() }) => ({
  name: "libvpx",
  version: pin.version,
  description: "VP8 and VP9 video codec library",
  license: "BSD-3-Clause",
  src: lib.source(pin),
  // Perl writes the header that picks each function's implementation.
  buildDeps: [perl],
  cache: lib.ccache(),
  env: { CC: "cc", CXX: "c++", CFLAGS: "-O3 -msimd128", CXXFLAGS: "-O3 -msimd128" },
  // BusyBox's diff does all it needs, but doesn't know --version.
  build: `
    sed -i 's/! diff --version/false/' configure
    ./configure --target=generic-gnu --prefix=/usr --enable-vp9-highbitdepth \\
      --disable-examples --disable-tools --disable-docs --disable-unit-tests
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
