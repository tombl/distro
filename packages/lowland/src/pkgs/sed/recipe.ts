// SPDX-License-Identifier: MIT

import { pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const sed = pkg(() => ({
  name: "sed",
  version: pin.version,
  description: "Edit text as it streams by",
  // The Info manual is under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  replaces: ["busybox"],
  source: source(pin),
  // SUBDIRS leaves out gnulib's own tests, which need mmap(). make would run perl
  // to write the manual page again, which is in the release.
  build: `
    ./configure --prefix=/ --disable-nls
    make -j$(nproc) SUBDIRS=. dist_man_MANS=
    make DESTDIR=/out SUBDIRS=. dist_man_MANS= install
    install -Dm644 doc/sed.1 /out/share/man/man1/sed.1
  `,
}));
