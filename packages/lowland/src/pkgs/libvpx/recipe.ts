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
  env: { CC: "cc", CXX: "c++", CFLAGS: "-msimd128", CXXFLAGS: "-msimd128" },
  // Only the library: FFmpeg is the program to use it with.
  //
  // BusyBox's diff does all it needs, but doesn't know --version.
  build: `
    sed -i 's/! diff --version/false/' configure
    ./configure --target=generic-gnu --prefix=/usr --enable-vp9-highbitdepth \\
      --enable-postproc --enable-vp9-postproc --enable-vp9-temporal-denoising \\
      --disable-examples --disable-tools --disable-docs --disable-unit-tests
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
