// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The posix target has os.execute and io.popen, but not C modules, which need
// dynamic loading: package.loadlib returns an error.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "lua",
  version: pin.version,
  description: "Small scripting language, made to be embedded",
  license: "MIT",
  src: lib.source(pin),
  outputs: { dev: true },
  build: `
    sed -i 's|"/usr/local/"|"/usr/"|' src/luaconf.h
    grep -q '"/usr/"' src/luaconf.h
    make -j"$CORES" posix CC=cc AR="ar rcu" RANLIB=ranlib
    make install INSTALL_TOP="$out/usr" INSTALL_MAN="$out/usr/share/man/man1"
    rmdir "$out/usr/share/lua/5.4" "$out/usr/share/lua" \
      "$out/usr/lib/lua/5.4" "$out/usr/lib/lua"
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
}));
