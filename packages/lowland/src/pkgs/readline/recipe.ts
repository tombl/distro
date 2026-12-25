// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, like zlib. Linking it takes -lreadline -lncursesw, so it brings
// the ncurses libraries along. Programs need the ncurses database at run time.
export default /* @__PURE__ */ lib.pkg(({ ncurses = pkgs.ncurses() }) => ({
  name: "readline",
  version: pin.version,
  description: "Library for editing lines typed at a prompt",
  // The Info manuals are under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  src: lib.source(pin),
  buildDeps: [ncurses.dev],
  runtimeDeps: [ncurses.dev],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared --enable-static --with-curses \
      bash_cv_termcap_lib=libncursesw
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
