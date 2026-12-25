// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Upstream's CMake build leaves out `ninja -t browse`, which needs fork().
export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox(), cmake = pkgs.cmake() }) => ({
  name: "ninja",
  version: pin.version,
  description: "Small build system that starts fast, for generated build files",
  license: "Apache-2.0",
  src: lib.source(pin),
  buildDeps: [cmake],
  // It runs each command with /bin/sh.
  runtimeDeps: [busybox],
  cache: lib.ccache(),
  build: `
    cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF
    cmake --build build -j "$CORES"
    install -Dm755 build/ninja "$out/usr/bin/ninja"
    install -Dm644 misc/bash-completion "$out/usr/share/bash-completion/completions/ninja"
  `,
}));
