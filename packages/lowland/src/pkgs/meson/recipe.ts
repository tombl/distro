// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(
  ({ ninja = pkgs.ninja(), pkgconf = pkgs.pkgconf(), python3 = pkgs.python3() }) => ({
    name: "meson",
    version: pin.version,
    description: "Configure and build C and C++ projects",
    license: "Apache-2.0",
    src: lib.source(pin, {
      patches: [
        host(new URL("./patches/wasm-machine.patch", import.meta.url)),
        host(new URL("./patches/wasm-lld.patch", import.meta.url)),
        // Lowland's own choice of a default, until programs can load libraries.
        host(new URL("./patches/static-default.patch", import.meta.url)),
      ],
    }),
    buildDeps: [python3],
    runtimeDeps: [ninja, pkgconf, python3],
    // There is no pip to install it with, but it is only Python files. Starting
    // is slow without the compiled ones, which must not depend on the time.
    build: `
      site=$(python3 -c 'import sysconfig; print(sysconfig.get_path("purelib"))')
      install -Dm755 meson.py "$out/usr/bin/meson"
      mkdir -p "$out$site"
      cp -r mesonbuild "$out$site"
      python3 -m compileall -q -s "$out" --invalidation-mode unchecked-hash "$out$site"
      install -Dm644 man/meson.1 "$out/usr/share/man/man1/meson.1"
      install -Dm644 data/shell-completions/bash/meson "$out/usr/share/bash-completion/completions/meson"
    `,
  }),
);
