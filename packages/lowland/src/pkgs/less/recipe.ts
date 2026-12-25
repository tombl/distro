// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ ncurses = pkgs.ncurses() }) => ({
  name: "less",
  version: pin.version,
  description: "Read text a screen at a time",
  // README offers the choice. The Less License is like BSD-2-Clause, but not
  // the same text, and has no SPDX identifier.
  license: "GPL-3.0-or-later OR LicenseRef-Less",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin),
  buildDeps: [ncurses.dev],
  // The terminal database.
  runtimeDeps: [ncurses],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --with-regex=posix
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
