// SPDX-License-Identifier: MIT

import { pkg, source } from "../lib/index.ts";
import { ncurses } from "../ncurses/recipe.ts";
import pin from "./source.json" with { type: "json" };

export const less = pkg(() => ({
  name: "less",
  version: pin.version,
  description: "Read text a screen at a time",
  // README offers the choice. The Less License is like BSD-2-Clause, but not
  // the same text, and has no SPDX identifier.
  license: "GPL-3.0-or-later OR LicenseRef-Less",
  // The terminal database.
  dependencies: [ncurses],
  replaces: ["busybox"],
  source: source(pin),
  buildDependencies: [ncurses],
  build: `
    ./configure --prefix=/ --with-regex=posix
    make -j$(nproc)
    make DESTDIR=/out install
  `,
}));
