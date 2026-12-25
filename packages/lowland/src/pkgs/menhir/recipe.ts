// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The generator, with the libraries that its parsers and other tools use.
export default /* @__PURE__ */ lib.pkg(({ dune = pkgs.dune() }) => ({
  name: "menhir",
  version: pin.version,
  description: "LR(1) parser generator for OCaml",
  // The second is for the runtime library.
  license: "GPL-2.0-only AND LGPL-2.0-only WITH OCaml-LGPL-linking-exception",
  src: lib.source(pin),
  buildDeps: [dune],
  maxMemory: 1024 ** 3,
  build: `
    packages=menhirLib,menhirCST,menhirGLR,menhirSdk,menhir
    dune build -j "$CORES" -p "$packages" @install
    dune install -p "$packages" --destdir "$out" --prefix /usr --libdir /usr/lib/ocaml \
      --mandir /usr/share/man --docdir /usr/share/doc
  `,
}));
