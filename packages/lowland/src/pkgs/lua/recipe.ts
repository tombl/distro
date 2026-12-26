// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The posix target has os.execute and io.popen, but not C modules, which need
// dynamic loading: package.loadlib returns an error.
export default /* @__PURE__ */ lib.pkg(
  ({ readline = pkgs.readline(), ncurses = pkgs.ncurses() }) => ({
    name: "lua",
    version: pin.version,
    apk: { revision: 1 },
    description: "Small scripting language, made to be embedded",
    // The second is readline's, which the interpreter contains.
    license: "MIT AND GPL-3.0-or-later",
    src: lib.source(pin),
    outputs: { dev: true },
    buildDeps: [readline],
    // The terminal database, for readline.
    runtimeDeps: [ncurses],
    build: `
    sed -i 's|"/usr/local/"|"/usr/"|' src/luaconf.h
    grep -q '"/usr/"' src/luaconf.h
    make -j"$CORES" posix CC=cc AR="ar rcu" RANLIB=ranlib \\
      MYCFLAGS=-DLUA_USE_READLINE MYLIBS="-lreadline -lncursesw"
    make install INSTALL_TOP="$out/usr" INSTALL_MAN="$out/usr/share/man/man1"
    rmdir "$out/usr/share/lua/5.4" "$out/usr/share/lua" \
      "$out/usr/lib/lua/5.4" "$out/usr/lib/lua"
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
  }),
);
