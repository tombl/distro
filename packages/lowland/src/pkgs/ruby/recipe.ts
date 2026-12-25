// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(
  ({ zlib = pkgs.zlib(), openssl = pkgs.openssl() }) => ({
    name: "ruby",
    version: pin.version,
    description: "Object-oriented scripting language",
    license: "Ruby OR BSD-2-Clause",
    src: lib.source(pin, {
      patches: [host(new URL("./patches/wasm.patch", import.meta.url))],
    }),
    buildDeps: [zlib, openssl.dev],
    runtimeDeps: [openssl],
    cache: lib.ccache(),
    maxMemory: 1024 ** 3,
    build: `
    ./configure --prefix=/usr --disable-shared --disable-install-doc \
      --disable-yjit --disable-zjit --with-baseruby=no \
      --with-static-linked-ext --with-out-ext=continuation,win32,win32ole \
      --with-coroutine=pthread --with-setjmp-type=setjmp \
      cppflags="-DHAVE_WORKING_FORK=1 -DCANNOT_FORK_WITH_PTHREAD=1" \
      LDFLAGS="-Wl,-z,stack-size=8388608" || { tail -50 config.log; exit 1; }
    make -j"$CORES" V=1
    make DESTDIR="$out" install
  `,
  }),
);
