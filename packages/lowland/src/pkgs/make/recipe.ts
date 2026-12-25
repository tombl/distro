// SPDX-License-Identifier: MIT

import { merge } from "../../build/index.ts";
import { busybox } from "../busybox/recipe.ts";
import { busybox_files, clang_files, pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const make = pkg(() => ({
  name: "make",
  version: pin.version,
  description: "Build programs from rules in a makefile",
  // The Info manual is under the GFDL, with cover texts.
  license: "GPL-3.0-or-later AND GFDL-1.3-invariants-or-later",
  // The shell runs the commands in a makefile.
  dependencies: [busybox],
  replaces: ["busybox"],
  source: source(pin),
  // Everything else is built with make, so this can't be.
  root: merge(clang_files, busybox_files),
  // The load directive needs dlopen(). configure uses make to track dependencies.
  build: `
    ./configure --prefix=/ --disable-nls --without-guile --disable-load \\
      --disable-dependency-tracking
    sh ./build.sh
    ./make DESTDIR=/out install
  `,
}));
