// SPDX-License-Identifier: MIT

import { file, host, merge, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// CMake looks for a file of this name itself. Programs here can't load shared
// libraries, so it builds static ones in their place, and needs no search path.
const platform = (language: string) => `include(Platform/Linux-Clang-${language})
set_property(GLOBAL PROPERTY TARGET_SUPPORTS_SHARED_LIBS FALSE)
set(CMAKE_SHARED_LIBRARY_RUNTIME_${language}_FLAG "")
`;

// Built as upstream does without a CMake: its own shell script makes a small
// one, which configures the rest. The libraries it includes are the ones
// upstream tests it with. OpenSSL is for downloads, as with FetchContent.
export default /* @__PURE__ */ lib.pkg(({ openssl = pkgs.openssl() }) => ({
  name: "cmake",
  version: pin.version,
  description: "Configure and build C and C++ projects, with CTest and CPack",
  // CMake is the first. The rest are of the libraries in it: curl, expat,
  // jsoncpp, libarchive, liblzma, librhash, libuv, nghttp2, zlib, bzip2, zstd.
  license:
    "BSD-3-Clause AND curl AND MIT AND BSD-2-Clause AND 0BSD AND Zlib AND bzip2-1.0.6 AND Apache-2.0",
  src: merge(
    lib.source(pin, {
      patches: [
        host(new URL("./patches/no-fork.patch", import.meta.url)),
        host(new URL("./patches/no-io-uring.patch", import.meta.url)),
      ],
    }),
    tree({
      "/Modules/Platform/Linux-Clang-C-wasm.cmake": file(platform("C")),
      "/Modules/Platform/Linux-Clang-CXX-wasm.cmake": file(platform("CXX")),
    }),
  ),
  buildDeps: [openssl.dev],
  runtimeDeps: [openssl],
  cache: lib.ccache(),
  maxMemory: 1024 ** 3,
  build: `
    ./bootstrap --prefix=/usr --parallel="$CORES" -- \\
      -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF -DBUILD_CursesDialog=OFF
    make -j"$CORES"
    make DESTDIR="$out" install
    rm -r "$out"/usr/doc
  `,
}));
