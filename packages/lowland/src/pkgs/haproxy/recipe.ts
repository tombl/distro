// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Without fork() there is no master process, daemon or external check, and the
// patch makes asking for them an error. It also calls each startup function
// with the type it has: upstream calls them all as if they took three
// arguments, which traps in WebAssembly.
//
// ARCH_FLAGS is -g unless set, and that debug information is twice the size of
// the program.
export default /* @__PURE__ */ lib.pkg(({ openssl = pkgs.openssl(), pcre2 = pkgs.pcre2() }) => ({
  name: "haproxy",
  version: pin.version,
  description: "TCP and HTTP load balancer and proxy",
  license: "GPL-2.0-or-later",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/one-process.patch", import.meta.url))],
  }),
  buildDeps: [openssl.dev, pcre2.dev],
  cache: lib.ccache(),
  build: `
    make -j"$CORES" TARGET=generic CC=cc LD=cc ARCH_FLAGS= OPT_CFLAGS=-O2 \
      USE_POLL=1 USE_EPOLL=1 USE_ACCEPT4=1 USE_PRCTL=1 USE_GETADDRINFO=1 \
      USE_LIBCRYPT=1 USE_CRYPT_H=1 USE_OPENSSL=1 USE_PCRE2=1 haproxy
    install -Dm755 haproxy "$out/usr/sbin/haproxy"
  `,
}));
