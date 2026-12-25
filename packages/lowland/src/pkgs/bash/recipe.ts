// SPDX-License-Identifier: MIT

import { download, file, merge, tree } from "../../build/index.ts";
import { busybox } from "../busybox/recipe.ts";
import { patched, pkg, source } from "../lib/index.ts";
import { ncurses } from "../ncurses/recipe.ts";
import { readline } from "../readline/recipe.ts";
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
const FILES = ["bash-clone.c", "bash-clone.h", "fork-shim.c"];

// There is no fork(), so Bash starts each child process with clone(), at a
// function of its own and on a new stack. fork-shim.c reports any call to
// fork() that is left.
//
// /bin/sh stays BusyBox's.
export const bash = pkg(() => {
  // GNU's own fixes to the release.
  const fixes = pin.patches.map(({ url, integrity }) => download(url, integrity));
  const patches = PATCHES.map((name) => file(new URL(`./patches/${name}.patch`, import.meta.url)));
  const files = FILES.map(
    (name) => [`/${name}`, file(new URL(`./${name}`, import.meta.url))] as const,
  );
  return {
    name: "bash",
    version: pin.version,
    description: "GNU's shell, for scripts and the command line",
    // The manual is under the GFDL.
    license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
    // The usual commands, and the terminal database.
    dependencies: [busybox, ncurses],
    source: merge(
      patched(patched(source(pin), fixes, { strip: 0 }), patches),
      tree(Object.fromEntries(files)),
    ),
    buildDependencies: [ncurses, readline],
    // The probes for these two answers call fork(), so they don't link, and what
    // configure then assumes is wrong.
    build: `
      cc -O2 -c bash-clone.c fork-shim.c
      ./configure --prefix=/ --enable-static-link --with-installed-readline \\
        --without-bash-malloc --disable-nls \\
        LOCAL_LIBS="./bash-clone.o ./fork-shim.o" \\
        bash_cv_pgrp_pipe=no bash_cv_wexitstatus_offset=8
      make -j$(nproc)
      make DESTDIR=/out install
      chmod 755 /out/bin/bashbug
    `,
  };
});
