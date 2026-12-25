// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { busybox } from "../busybox/recipe.ts";
import { patched, pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const gawk = pkg(() => ({
  name: "gawk",
  version: pin.version,
  description: "GNU's awk, a language for processing text",
  // The Info manuals are under the GFDL, and have invariant sections.
  license: "GPL-3.0-or-later AND GFDL-1.3-invariants-or-later",
  // system() and pipes run /bin/sh.
  dependencies: [busybox],
  replaces: ["busybox"],
  source: patched(source(pin), [
    file(new URL("./patches/wasm-posix-spawn.patch", import.meta.url)),
    file(new URL("./patches/pty-callback-clone.patch", import.meta.url)),
  ]),
  // Extensions written in C need dlopen().
  build: `
    ./configure --prefix=/ --datadir=/usr/share --libexecdir=/usr/libexec --disable-nls \\
      --disable-extensions
    make -j$(nproc)
    make DESTDIR=/out install
  `,
}));
