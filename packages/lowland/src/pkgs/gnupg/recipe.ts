// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Of the tools, only those that people use: two of the others fork.
const DIRS = "m4 common regexp kbx g10 sm agent doc";
const TOOLS = "gpgconf gpg-connect-agent gpgsplit gpgtar";

// The patches start programs with clone(), and need no mmap() when there is no
// dirmngr. That one fetches keys and certificates from servers, and would need
// GnuTLS. Smart cards and TPMs have no devices here. keyboxd is a daemon for
// keeping keys in SQLite, off unless asked for.
export default /* @__PURE__ */ lib.pkg(
  ({
    pkgconf = pkgs.pkgconf(),
    libgpgError = pkgs.libgpgError(),
    libassuan = pkgs.libassuan(),
    libgcrypt = pkgs.libgcrypt(),
    libksba = pkgs.libksba(),
    npth = pkgs.npth(),
    zlib = pkgs.zlib(),
    bzip2 = pkgs.bzip2(),
    readline = pkgs.readline(),
    sqlite3 = pkgs.sqlite3(),
    busybox = pkgs.busybox(),
    pinentry = pkgs.pinentry(),
  }) => ({
    name: "gnupg",
    version: pin.version,
    description: "OpenPGP and S/MIME encryption and signatures",
    license: "GPL-3.0-or-later",
    src: lib.source(pin, {
      patches: [
        host(new URL("./patches/clone-programs.patch", import.meta.url)),
        host(new URL("./patches/clone-agent.patch", import.meta.url)),
        host(new URL("./patches/pinentry-hook.patch", import.meta.url)),
        host(new URL("./patches/mmap-dirmngr.patch", import.meta.url)),
      ],
    }),
    buildDeps: [
      pkgconf,
      libgpgError,
      libassuan,
      libgcrypt,
      libksba,
      npth,
      zlib,
      bzip2,
      readline,
      sqlite3.dev,
    ],
    // addgnupghome and applygnupgdefaults are shell scripts.
    runtimeDeps: [busybox, pinentry],
    cache: lib.ccache(),
    build: `
    ./configure --prefix=/usr --sbindir=/usr/bin \
      --disable-dirmngr --disable-keyboxd --disable-scdaemon --disable-tpm2d \
      --disable-card-support --disable-wks-tools --disable-ldap --disable-tests
    make -j"$CORES" SUBDIRS="${DIRS}"
    make -j"$CORES" -C tools bin_PROGRAMS="${TOOLS}"
    make DESTDIR="$out" SUBDIRS="${DIRS}" install
    make DESTDIR="$out" -C tools bin_PROGRAMS="${TOOLS}" install
  `,
  }),
);
