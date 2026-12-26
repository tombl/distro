// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patch lets --background go on in a clone() of the process.
export default /* @__PURE__ */ lib.pkg(
  ({
    pkgconf = pkgs.pkgconf(),
    perl = pkgs.perl(),
    openssl = pkgs.openssl(),
    zlib = pkgs.zlib(),
    busybox = pkgs.busybox(),
    caCertificates = pkgs.caCertificates(),
  }) => ({
    name: "wget",
    version: pin.version,
    description: "Download files and whole sites over HTTP and FTP",
    // The Info manual is under the GFDL.
    license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
    apk: { replaces: ["busybox"] },
    src: lib.source(pin, {
      patches: [host(new URL("./patches/clone-background.patch", import.meta.url))],
    }),
    // Perl writes the manual page.
    buildDeps: [pkgconf, perl, openssl.dev, zlib],
    // --use-askpass runs a program.
    runtimeDeps: [busybox, caCertificates],
    cache: lib.ccache(),
    build: `
    ./configure --prefix=/usr --with-ssl=openssl --without-libpsl
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
  }),
);
