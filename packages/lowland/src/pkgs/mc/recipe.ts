// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Copying in the background and the remote shell file system would have to
// fork(), so they are left out. configure looks for stdscr, a variable, as if
// it were a function, which wasm-ld refuses.
export default /* @__PURE__ */ lib.pkg(
  ({
    busybox = pkgs.busybox(),
    glib = pkgs.glib(),
    ncurses = pkgs.ncurses(),
    perl = pkgs.perl(),
    pkgconf = pkgs.pkgconf(),
  }) => ({
    name: "mc",
    version: pin.version,
    description: "Midnight Commander, a file manager, viewer and editor for the terminal",
    license: "GPL-3.0-or-later",
    src: lib.source(pin, {
      patches: [host(new URL("./patches/clone.patch", import.meta.url))],
    }),
    // Perl turns the manual into mc's help.
    buildDeps: [glib.dev, ncurses.dev, perl, pkgconf],
    // A shell for commands and for the scripts that open files, and the
    // terminal database.
    runtimeDeps: [busybox, ncurses],
    cache: lib.ccache(),
    env: { PKG_CONFIG: "pkg-config --static", ac_cv_search_stdscr: "none required" },
    build: `
    ./configure --prefix=/usr --sysconfdir=/etc --with-screen=ncurses \
      --without-x --without-gpm-mouse --disable-nls --disable-vfs-shell \
      --disable-background --disable-tests --disable-doxygen-doc
    # libtool drops this one of GLib's libraries when it joins mc's own.
    make -j"$CORES" LIBS=-lpcre2-8
    make DESTDIR="$out" LIBS=-lpcre2-8 install
  `,
  }),
);
