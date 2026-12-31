// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const src = () =>
  lib.source(pin, {
    patches: [host(new URL("./patches/run-command-posix-spawn.patch", import.meta.url))],
  });

// The patch starts every child with posix_spawn(): Git's own subcommands,
// hooks, the pager and the editor. Git's configure is optional, and only
// chooses some of these settings:
// - NO_MMAP: read files into memory, as the kernel can't map them here.
// - NO_REGEX: musl's regular expressions lack REG_STARTEND, so use Git's own.
// - NO_POSIX_GOODIES: leave out running in the background, which forks. Without
//   it, "git gc --detach" and "git daemon --detach" report an error.
// - NO_OPENSSL: only for imap-send and optional hashes. HTTPS is libcurl's.
// - NO_EXPAT: only for pushing over WebDAV.
// - NO_PERL, NO_PYTHON, NO_TCLTK: only for mail, Subversion, Perforce, gitweb
//   and the windows of gitk and git-gui.
// - NO_RUST: only for parts that Git also has in C. Alpine and Debian do
//   without it too.
export default /* @__PURE__ */ lib.pkg(
  ({
    zlib = pkgs.zlib(),
    curl = pkgs.curl(),
    busybox = pkgs.busybox(),
    caCertificates = pkgs.caCertificates(),
  }) => ({
    name: "git",
    version: pin.version,
    description: "Track changes to source code, and share them",
    // Git's own code is version 2 only, with some that allows later versions.
    // xdiff and the regular expressions are under the LGPL, reftable is
    // BSD-3-Clause, and sha1dc is MIT.
    license: "GPL-2.0-only AND GPL-2.0-or-later AND LGPL-2.1-or-later AND BSD-3-Clause AND MIT",
    src: src(),
    buildDeps: [zlib, curl.dev],
    runtimeDeps: [busybox, caCertificates],
    cache: lib.ccache(),
    // Without mmap(), Git keeps up to 256 MiB of packs in memory besides its
    // other caches.
    maxMemory: 1024 ** 3,
    // CFLAGS leaves out -g, which makes the programs three times the size.
    // LINK_FUZZ_PROGRAMS would build fuzzers, with linker flags LLD's
    // WebAssembly port lacks.
    build: `
    set -- prefix=/usr CC=cc AR=ar CFLAGS="-O2 -Wall" NO_RUST=1 NO_MMAP=1 NO_REGEX=1 \
      NO_POSIX_GOODIES=1 NO_OPENSSL=1 NO_PERL=1 NO_TCLTK=1 NO_PYTHON=1 \
      NO_GETTEXT=1 NO_EXPAT=1 PERL_PATH=/usr/bin/perl LINK_FUZZ_PROGRAMS= \
      NO_INSTALL_HARDLINKS=1 INSTALL_SYMLINKS=1 \
      CURL_LDFLAGS="$(curl-config --static-libs)"
    make -j"$CORES" "$@"
    make DESTDIR="$out" "$@" install
  `,
  }),
);
