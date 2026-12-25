// SPDX-License-Identifier: MIT

import { pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The posix target has no C modules, which need dlopen(): package.loadlib returns an error.
export const lua = pkg(() => ({
  name: "lua",
  version: pin.version,
  description: "Small scripting language, made to be embedded",
  license: "MIT",
  source: source(pin),
  build: `
    sed -i 's|"/usr/local/"|"/usr/"|' src/luaconf.h
    grep -q '"/usr/"' src/luaconf.h
    make -j$(nproc) posix CC=cc AR="ar rcu" RANLIB=ranlib
    make install INSTALL_TOP=/out INSTALL_MAN=/out/share/man/man1 \\
      INSTALL_LMOD=/out/usr/share/lua/5.4 INSTALL_CMOD=/out/usr/lib/lua/5.4
  `,
}));
