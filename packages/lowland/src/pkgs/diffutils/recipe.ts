// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { coreutils } from "../coreutils/recipe.ts";
import { patched, pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const diffutils = pkg(() => ({
  name: "diffutils",
  version: pin.version,
  description: "Show and merge the differences between files",
  // The Info manual is under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  // diff --paginate runs pr.
  dependencies: [coreutils],
  replaces: ["busybox"],
  source: patched(source(pin), [
    file(new URL("./patches/no-stack-overflow-recovery.patch", import.meta.url)),
  ]),
  env: { PR_PROGRAM: "/bin/pr" },
  // SUBDIRS leaves out gnulib's own tests, which need mmap().
  build: `
    ./configure --prefix=/ --disable-nls
    make -j$(nproc) SUBDIRS="lib src doc man"
    make DESTDIR=/out SUBDIRS="lib src doc man" install
  `,
}));
