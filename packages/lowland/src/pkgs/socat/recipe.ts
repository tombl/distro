// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patch starts the children of EXEC, SYSTEM and SHELL addresses with
// clone(). The "fork" option can't work that way, and reports an error.
export default /* @__PURE__ */ lib.pkg(
  ({
    openssl = pkgs.openssl(),
    readline = pkgs.readline(),
    ncurses = pkgs.ncurses(),
    busybox = pkgs.busybox(),
    caCertificates = pkgs.caCertificates(),
  }) => ({
    name: "socat",
    version: pin.version,
    description: "Relay data between files, sockets and programs",
    // The README says version 2 without "or later". Its permission to link OpenSSL
    // covers that library's old licence, not the Apache one of version 3.
    license: "GPL-2.0-only",
    src: lib.source(pin, {
      patches: [host(new URL("./patches/clone-processes.patch", import.meta.url))],
    }),
    buildDeps: [openssl.dev, readline, ncurses.dev],
    // SYSTEM and SHELL addresses run /bin/sh. OPENSSL ones check the server
    // against the system's certificates.
    runtimeDeps: [busybox, caCertificates],
    cache: lib.ccache(),
    // The three wrappers need bash, and the "fork" option.
    build: `
    ./configure --prefix=/usr --enable-openssl --enable-readline --disable-libwrap
    make -j"$CORES" progs
    make DESTDIR="$out" install
    rm "$out"/usr/bin/socat-*.sh
  `,
  }),
);
