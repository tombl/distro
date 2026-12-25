// SPDX-License-Identifier: MIT

import { exec, fetch, host, tree, union } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The archive without its 24,000 tests. In the build machine, each would take a
// 64 KiB page of memory, 1.5 GB in all.
const unpacked = () =>
  exec({
    label: "unpack",
    root: union(lib.shell, tree({ "/src.archive": fetch(pin.url, pin.integrity) })),
    env: lib.BUILD_ENV,
    argv: [
      "sh",
      "-ec",
      `mkdir /out
tar -xf /src.archive -C /out --strip-components 1 --exclude '*.phpt'`,
    ],
  });

// The command line and its web server, with every extension linked in: `dl()`
// can't load more. The patch gives each fiber a thread, and pcntl_fork() fails.
//
// OPcache needs shared memory, so it stays off. It would look for
// memfd_create(), which musl declares beside mmap().
//
// set_time_limit() can't stop a loop that makes no system calls: see
// docs/limits.md.
export default /* @__PURE__ */ lib.pkg(
  ({
    pkgconf = pkgs.pkgconf(),
    zlib = pkgs.zlib(),
    openssl = pkgs.openssl(),
    curl = pkgs.curl(),
    sqlite3 = pkgs.sqlite3(),
    readline = pkgs.readline(),
    ncurses = pkgs.ncurses(),
    libxml2 = pkgs.libxml2(),
    busybox = pkgs.busybox(),
  }) => ({
    name: "php",
    version: pin.version,
    description: "Scripting language for the web and the command line",
    license: "BSD-3-Clause",
    src: lib.patch(unpacked(), [host(new URL("./patches/wasm.patch", import.meta.url))]),
    buildDeps: [pkgconf, zlib, openssl.dev, curl.dev, sqlite3.dev, readline, libxml2.dev],
    runtimeDeps: [busybox, ncurses, openssl],
    cache: lib.ccache(),
    maxMemory: 1024 ** 3,
    build: `
    ./configure --prefix=/usr --mandir=/usr/share/man --sysconfdir=/etc/php --with-config-file-path=/etc/php \
      --without-pear --disable-cgi --disable-phpdbg \
      --with-zlib --with-openssl --with-curl --with-readline \
      --with-sqlite3 --with-pdo-sqlite --enable-mbstring --disable-mbregex --enable-bcmath \
      --enable-pcntl --enable-sockets --disable-opcache-jit --without-pcre-jit \
      ac_cv_func_memfd_create=no
    make -j"$CORES"
    make INSTALL_ROOT="$out" install-cli install-pharcmd
  `,
  }),
);
