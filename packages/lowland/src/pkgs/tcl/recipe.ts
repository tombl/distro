// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Without dynamic loading, `load` returns an error. The packages in C that come
// with Tcl (itcl, sqlite3, tdbc and thread) are left out: they are made to be
// loaded.
//
// Upstream adds Tcl's own scripts to the end of tclsh, as a ZIP archive. A
// WebAssembly module with anything added isn't valid, so they are files, as in
// Debian.
//
// The notifier for epoll() includes <sys/queue.h>, which musl doesn't have, so
// this uses the one for select().
export default /* @__PURE__ */ lib.pkg(({ zlib = pkgs.zlib() }) => ({
  name: "tcl",
  version: pin.version,
  description: "Embeddable scripting language, with its tclsh shell",
  license: "TCL",
  src: lib.source(pin, {
    patches: [
      host(new URL("./patches/spawn.patch", import.meta.url)),
      host(new URL("./patches/thread-start.patch", import.meta.url)),
      host(new URL("./patches/zipfs-read.patch", import.meta.url)),
    ],
  }),
  buildDeps: [zlib],
  outputs: { dev: true },
  cache: lib.ccache(),
  build: `
    cd unix
    ./configure --prefix=/usr --mandir=/usr/share/man --disable-zipfs \\
      ac_cv_header_sys_epoll_h=no
    make -j"$CORES" binaries libraries
    make DESTDIR="$out" install-binaries install-libraries install-tzdata install-msgs
    make DESTDIR="$dev" install-headers
    ln -s tclsh9.1 "$out/usr/bin/tclsh"
    cd "$out"
    find usr -name '*.a' -o -name '*.sh' -o -name '*.pc' | while read -r file; do
      mkdir -p "$dev/\${file%/*}"
      mv "$file" "$dev/$file"
    done
  `,
}));
