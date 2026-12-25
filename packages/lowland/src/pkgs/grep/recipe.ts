// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { patched, pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const grep = pkg(() => ({
  name: "grep",
  version: pin.version,
  description: "Find lines that match a pattern",
  // The Info manual is under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  replaces: ["busybox"],
  source: patched(source(pin), [
    file(new URL("./patches/no-stack-overflow-recovery.patch", import.meta.url)),
  ]),
  // SUBDIRS leaves out gnulib's own tests, which need mmap().
  build: `
    ./configure --prefix=/ --disable-nls
    make -j$(nproc) SUBDIRS="lib doc src"
    make DESTDIR=/out SUBDIRS="lib doc src" install
  `,
}));
