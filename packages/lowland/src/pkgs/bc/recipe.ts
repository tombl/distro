// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(
  ({ readline = pkgs.readline(), ncurses = pkgs.ncurses() }) => ({
    name: "bc",
    version: pin.version,
    description: "Arbitrary-precision calculators bc and dc",
    license: "GPL-3.0-or-later",
    apk: { replaces: ["busybox"] },
    src: lib.source(pin),
    buildDeps: [readline],
    // The terminal database.
    runtimeDeps: [ncurses],
    cache: lib.ccache(),
    // configure refuses to use Readline without Flex. The scanner in the release
    // is made with Flex, so there's no need to have it. The Info manuals need
    // makeinfo, and say little more than the man pages.
    build: `
    ./configure --prefix=/usr --with-readline ac_cv_prog_LEX=flex \\
      ac_cv_prog_lex_root=lex.yy ac_cv_lib_lex="none needed" ac_cv_prog_lex_yytext_pointer=yes
    make -j"$CORES" SUBDIRS="lib bc dc"
    make SUBDIRS="bc dc" DESTDIR="$out" install
    make -C doc DESTDIR="$out" install-man
  `,
  }),
);
