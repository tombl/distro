// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Only the ones for a terminal. `pinentry` is the full-screen one.
export default /* @__PURE__ */ lib.pkg(
  ({
    pkgconf = pkgs.pkgconf(),
    libgpgError = pkgs.libgpgError(),
    libassuan = pkgs.libassuan(),
    ncurses = pkgs.ncurses(),
  }) => ({
    name: "pinentry",
    version: pin.version,
    description: "Asks for the passphrases of GnuPG's keys",
    license: "GPL-2.0-or-later",
    src: lib.source(pin),
    buildDeps: [pkgconf, libgpgError, libassuan, ncurses.dev],
    // The terminal database.
    runtimeDeps: [ncurses],
    cache: lib.ccache(),
    // pkg-config's flags for ncursesw leave out its wide characters.
    build: `
    ./configure --prefix=/usr --disable-doc --disable-libsecret \
      --enable-pinentry-curses --enable-pinentry-tty CPPFLAGS=-DNCURSES_WIDECHAR=1
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
  }),
);
