// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "findutils",
  version: pin.version,
  description: "Find files, and run commands on them",
  // The Info manuals are under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin, {
    patches: [host(new URL("./patches/wasm-posix-spawn.patch", import.meta.url))],
  }),
  // updatedb is a shell script.
  runtimeDeps: [busybox],
  cache: lib.ccache(),
  // Leave out gnulib's own tests. updatedb gets the path of the sort it runs
  // from make.
  build: `
    sed -i '/^SUBDIRS = /s/ gnulib-tests//' Makefile.in
    ./configure --prefix=/usr --libexecdir=/usr/libexec --localstatedir=/var --disable-nls
    make -j"$CORES" SORT=/usr/bin/sort
    make DESTDIR="$out" SORT=/usr/bin/sort install
  `,
}));
