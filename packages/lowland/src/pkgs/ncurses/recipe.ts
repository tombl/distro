// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The terminal database, which programs read at run time, and the static
// libraries in `dev`. The names without the wide-character suffix lead to the
// same libraries. There is no separate libtinfo.
export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "ncurses",
  version: pin.version,
  description: "Library and terminal database for text interfaces",
  license: "X11-distribute-modifications-variant",
  src: lib.source(pin),
  // ncursesw6-config is a shell script.
  outputs: { dev: { runtimeDeps: [busybox] } },
  cache: lib.ccache(),
  // tic is built to compile the database, but not installed. configure would
  // choose ar flags that record the time in the libraries.
  build: `
    ./configure --prefix=/usr cf_cv_ar_flags=-curv \
      --without-shared --without-debug --without-manpages \
      --without-cxx --without-cxx-binding --without-tests \
      --disable-stripping --disable-overwrite --enable-widec \
      --enable-pc-files --with-pkg-config-libdir=/usr/lib/pkgconfig \
      --with-default-terminfo-dir=/usr/share/terminfo \
      --with-terminfo-dirs=/etc/terminfo:/usr/share/terminfo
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
