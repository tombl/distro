// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { busybox } from "../busybox/recipe.ts";
import { patched, pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const findutils = pkg(() => ({
  name: "findutils",
  version: pin.version,
  description: "Find files, and run commands on them",
  // The Info manuals are under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  // updatedb is a shell script that runs /usr/bin/sort.
  dependencies: [busybox],
  replaces: ["busybox"],
  source: patched(source(pin), [
    file(new URL("./patches/wasm-posix-spawn.patch", import.meta.url)),
  ]),
  // The first command leaves out gnulib's own tests.
  build: `
    sed -i '/^SUBDIRS = /s/ gnulib-tests//' Makefile.in
    ./configure --prefix=/ --libexecdir=/usr/libexec --localstatedir=/var --disable-nls
    make -j$(nproc) SORT=/usr/bin/sort
    make DESTDIR=/out SORT=/usr/bin/sort install
  `,
}));
