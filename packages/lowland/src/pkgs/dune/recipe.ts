// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Bytecode with its own runtime inside, as every OCaml program is here.
//
// boot/bootstrap.ml loads unix into the toplevel, which needs dynamic loading.
// Linking the same modules into a program does the same work.
export default /* @__PURE__ */ lib.pkg(({ ocaml = pkgs.ocaml(), clang = pkgs.clang() }) => ({
  name: "dune",
  version: pin.version,
  description: "Build system for OCaml projects",
  license: "MIT",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/wasm-posix-spawn.patch", import.meta.url))],
  }),
  buildDeps: [ocaml],
  // It links every program with a C compiler.
  runtimeDeps: [ocaml, clang],
  maxMemory: 1024 ** 3,
  build: `
    ocamllex -ml -q -o boot/pps.ml boot/pps.mll
    (
      cd boot
      ocamlc -custom -I +unix unix.cma \
        pps.mli pps.ml types.ml libs.mli libs.ml duneboot.ml -o ../duneboot
    )
    ./duneboot -j "$CORES"
    install -Dm755 _boot/dune.exe "$out/usr/bin/dune"
  `,
}));
