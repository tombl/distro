// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The terminal database, which programs read at run time, and the static
// libraries in `dev`. There is no separate libtinfo: -ltinfo and the names
// without the wide-character suffix all lead to the libraries built here.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "ncurses",
  version: pin.version,
  description: "Library and terminal database for text interfaces",
  license: "X11-distribute-modifications-variant",
  src: lib.source(pin),
  outputs: { dev: true },
  cache: lib.ccache(),
  // tic is built to compile the database, but not installed. configure would
  // choose ar flags that record the time in the libraries.
  build: `
    ./configure --prefix=/usr cf_cv_ar_flags=-curv \
      --without-shared --without-debug --without-ada --without-manpages \
      --without-cxx --without-cxx-binding --without-tests \
      --disable-stripping --disable-overwrite --enable-widec \
      --with-default-terminfo-dir=/usr/share/terminfo \
      --with-terminfo-dirs=/usr/share/terminfo:/etc/terminfo
    make -j"$CORES"
    make DESTDIR="$dev" install.libs install.includes
    make DESTDIR="$out" install.data
    rm -f "$out/usr/lib/terminfo"
    rmdir "$out/usr/lib" 2>/dev/null || true
    for name in ncurses form panel menu; do
      ln -s "lib$name"w.a "$dev/usr/lib/lib$name.a"
    done
    cd "$dev/usr/include"
    ln -s ncursesw ncurses
    for header in ncursesw/*.h; do ln -s "$header" .; done
  `,
}));
