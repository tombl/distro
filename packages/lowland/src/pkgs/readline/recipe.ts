// SPDX-License-Identifier: MIT

import { pkg, source } from "../lib/index.ts";
import { ncurses } from "../ncurses/recipe.ts";
import pin from "./source.json" with { type: "json" };

export const readline = pkg(() => ({
  name: "readline",
  version: pin.version,
  description: "Library for editing lines typed at a prompt",
  // The Info manuals are under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  source: source(pin),
  buildDependencies: [ncurses],
  build: `
    ./configure --prefix=/ --disable-shared --with-curses bash_cv_termcap_lib=libncursesw
    make -j$(nproc)
    make DESTDIR=/out install
  `,
}));
