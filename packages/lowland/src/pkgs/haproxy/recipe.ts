// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The features are Alpine's, but for the JIT compiler of PCRE2. External checks are
// errors, see the patch.
//
// ARCH_FLAGS is -g unless set, and that debug information is twice the size of
// the program.
export default /* @__PURE__ */ lib.pkg(
  ({ lua = pkgs.lua(), openssl = pkgs.openssl(), pcre2 = pkgs.pcre2() }) => ({
    name: "haproxy",
    version: pin.version,
    description: "TCP and HTTP load balancer and proxy",
    license: "GPL-2.0-or-later",
    src: lib.source(pin, {
      patches: [host(new URL("./patches/clone-processes.patch", import.meta.url))],
    }),
    buildDeps: [lua.dev, openssl.dev, pcre2.dev],
    cache: lib.ccache(),
    build: `
    make -j"$CORES" TARGET=linux-musl CC=cc LD=cc ARCH_FLAGS= \
      USE_LUA=1 LUA_LIB_NAME=lua USE_OPENSSL=1 USE_PCRE2=1 USE_PROMEX=1 USE_QUIC=1 haproxy
    install -Dm755 haproxy "$out/usr/bin/haproxy"
  `,
  }),
);
