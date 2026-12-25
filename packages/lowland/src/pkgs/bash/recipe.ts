// SPDX-License-Identifier: MIT

import { fetch, host, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

const PATCHES = [
  "wasm-anonfile",
  "wasm-callback-clone",
  "wasm-execute-callbacks",
  "wasm-fork-shim",
  "wasm-main",
  "wasm-simple-command-clone",
  "wasm-disk-command-clone",
  "wasm-process-substitution-clone",
  "wasm-coproc-clone",
  "wasm-null-command-clone",
  "wasm-launch-sigint",
  "wasm-child-redirection-jump",
];

// There is no fork(), so Bash starts each child process with clone(), at a
// function of its own and on a new stack. fork-shim.c reports any call to
// fork() that is left.
//
// /bin/sh stays BusyBox's.
export default /* @__PURE__ */ lib.pkg(
  ({ busybox = pkgs.busybox(), ncurses = pkgs.ncurses(), readline = pkgs.readline() }) => ({
    name: "bash",
    version: pin.version,
    description: "GNU's shell, for scripts and the command line",
    // The manual is under the GFDL.
    license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
    src: tree({
      "/": lib.patch(
        // GNU's own fixes to the release.
        lib.patch(
          lib.source(pin),
          pin.patches.map(({ url, integrity }) => fetch(url, integrity)),
          { strip: 0 },
        ),
        PATCHES.map((name) => host(new URL(`./patches/${name}.patch`, import.meta.url))),
      ),
      ...Object.fromEntries(
        ["bash-clone.c", "bash-clone.h", "fork-shim.c"].map((name) => [
          `/${name}`,
          host(new URL(`./${name}`, import.meta.url)),
        ]),
      ),
    }),
    buildDeps: [readline],
    // The usual commands, and the terminal database.
    runtimeDeps: [busybox, ncurses],
    cache: lib.ccache(),
    // The probes that call fork() don't link, and their fallbacks are wrong.
    build: `
    cc -O2 -c bash-clone.c fork-shim.c
    ./configure --prefix=/usr --enable-static-link --disable-nls --without-bash-malloc \\
      --with-installed-readline \\
      LOCAL_LIBS="./bash-clone.o ./fork-shim.o" \\
      bash_cv_pgrp_pipe=no bash_cv_wexitstatus_offset=8
    make -j"$CORES"
    make DESTDIR="$out" install
    # Scripts start with #!/bin/bash.
    mkdir "$out/bin"
    ln -s ../usr/bin/bash "$out/bin/bash"
  `,
  }),
);
