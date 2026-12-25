// SPDX-License-Identifier: MIT

import { pkg } from "../lib/pkg.ts";
import { seed } from "../lib/seed.ts";
import { source } from "../lib/source.ts";
import pin from "./source.json" with { type: "json" };

/** GNU make without the shell it needs at run time, for `lib.stdenv()`. */
export const make = /* @__PURE__ */ pkg(() => ({
  name: "make",
  version: pin.version,
  description: "Build programs from rules in a makefile",
  // The Info manual is under the GFDL, with cover texts.
  license: "GPL-3.0-or-later AND GFDL-1.3-invariants-or-later",
  src: source(pin),
  // Everything else builds with this make, so it starts from the seed alone:
  // build.sh compiles it, and the result installs itself.
  root: seed,
  // No dlopen(), which the load directive needs. Tracking dependencies takes a
  // make to set up.
  build: `
    ./configure --prefix=/usr --disable-nls --disable-load \\
      --disable-dependency-tracking
    sh ./build.sh
    ./make DESTDIR="$out" install
  `,
}));
