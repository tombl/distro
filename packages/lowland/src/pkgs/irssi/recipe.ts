// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Without Perl scripts, which need a libperl that a program can link. -mgc lets
// the patch ask a function for its type.
export default /* @__PURE__ */ lib.pkg(
  ({
    caCertificates = pkgs.caCertificates(),
    glib = pkgs.glib(),
    meson = pkgs.meson(),
    ncurses = pkgs.ncurses(),
    openssl = pkgs.openssl(),
    perl = pkgs.perl(),
  }) => ({
    name: "irssi",
    version: pin.version,
    description: "Chat on IRC from the terminal",
    // COPYING also allows linking to OpenSSL.
    license: "GPL-2.0-or-later",
    src: lib.source(pin, {
      patches: [host(new URL("./patches/function-types-and-clone.patch", import.meta.url))],
    }),
    // Perl writes the help files.
    buildDeps: [glib.dev, meson, ncurses.dev, openssl.dev, perl],
    // To trust servers, and the terminal database.
    runtimeDeps: [caCertificates, ncurses],
    cache: lib.ccache(),
    env: { CFLAGS: "-O2 -mgc" },
    build: `
    meson setup build --prefix=/usr --sysconfdir=/etc --buildtype=plain \
      -Dwith-perl=no -Dwith-otr=no -Ddisable-utf8proc=yes -Denable-true-color=yes
    ninja -C build
    DESTDIR="$out" meson install -C build --no-rebuild
    rm -r "$out/usr/include"
  `,
  }),
);
