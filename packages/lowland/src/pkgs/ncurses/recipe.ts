// SPDX-License-Identifier: MIT

import { busybox } from "../busybox/recipe.ts";
import { pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static libraries, and the terminal database that programs read when they run.
export const ncurses = pkg(() => ({
  name: "ncurses",
  version: pin.version,
  description: "Library and terminal database for text interfaces",
  license: "X11-distribute-modifications-variant",
  // ncursesw6-config is a shell script.
  dependencies: [busybox],
  source: source(pin),
  // tic compiles the database, but isn't installed. By default, ar would record
  // the time.
  build: `
    ./configure --prefix=/ cf_cv_ar_flags=-curv \\
      --without-shared --without-debug --without-ada --without-manpages \\
      --without-cxx-binding --without-tests --disable-stripping --enable-widec \\
      --enable-symlinks --with-default-terminfo-dir=/share/terminfo \\
      --with-terminfo-dirs=/share/terminfo:/usr/share/terminfo:/etc/terminfo
    make -j$(nproc)
    make DESTDIR=/out install.libs install.includes
    mkdir -p /out/share/terminfo /out/share/tabset
    progs/tic -x -o /out/share/terminfo misc/terminfo.src
    cp misc/tabset/* /out/share/tabset

    # Names without the suffix for wide characters.
    for name in ncurses form panel menu; do
      ln -s "lib$name"w.a "/out/lib/lib$name.a"
    done
    cd /out/include
    ln -s ncursesw ncurses
    for header in ncursesw/*.h; do ln -s "$header" .; done
  `,
}));
