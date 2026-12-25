// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The text interface, and the helper that watches for changes.
export default /* @__PURE__ */ lib.pkg(({ ocaml = pkgs.ocaml(), busybox = pkgs.busybox() }) => ({
  name: "unison",
  version: pin.version,
  description: "Synchronize files in both directions, on one computer or between two",
  license: "GPL-3.0-or-later",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/no-fork.patch", import.meta.url))],
  }),
  buildDeps: [ocaml],
  // It runs external merge and diff programs with /bin/sh.
  runtimeDeps: [busybox],
  maxMemory: 1024 ** 3,
  build: `
    make tui fsmonitor manpage
    install -Dm755 -t "$out/usr/bin" src/unison src/unison-fsmonitor
    install -Dm644 man/unison.1 "$out/usr/share/man/man1/unison.1"
  `,
}));
