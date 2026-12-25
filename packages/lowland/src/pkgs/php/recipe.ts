// SPDX-License-Identifier: MIT

import { exec, fetch, host, tree, union } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

const PATCHES = [
  "allocator-without-mmap",
  "fiber-threads",
  "static-extensions",
  "stack-limit",
  "process-without-fork",
  "pcntl-clone",
  "cli-server-workers",
  "readline-static",
  "configure",
];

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
// can't load more. Each fiber has a thread. pcntl_fork() throws an Error in a
// callback from C and while there are fibers. There is no FPM, whose processes
// share memory.
//
// Without shared memory, OPcache can only keep compiled scripts in files. Set
// opcache.file_cache to a directory and opcache.file_cache_only to 1.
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
    oniguruma = pkgs.oniguruma(),
    busybox = pkgs.busybox(),
  }) => ({
    name: "php",
    version: pin.version,
    description: "Scripting language for the web and the command line",
    license: "BSD-3-Clause",
    src: lib.patch(
      unpacked(),
      PATCHES.map((name) => host(new URL(`./patches/${name}.patch`, import.meta.url))),
    ),
    buildDeps: [
      pkgconf,
      zlib,
      openssl.dev,
      curl.dev,
      sqlite3.dev,
      readline,
      libxml2.dev,
      oniguruma,
    ],
    // A shell for exec(), the terminal database, and OpenSSL's certificates.
    runtimeDeps: [busybox, ncurses, openssl],
    cache: lib.ccache(),
    maxMemory: 1024 ** 3,
    // The stack does grow down. The test compares the addresses of two stack frames,
    // and those are equal in WebAssembly when neither function keeps data on it.
    // musl has memfd_create() but doesn't declare it.
    build: `
    ./configure --prefix=/usr --mandir=/usr/share/man \
      --sysconfdir=/etc/php --with-config-file-path=/etc/php \
      --without-pear --disable-cgi --disable-phpdbg \
      --with-zlib --with-openssl --with-curl --with-readline \
      --with-sqlite3 --with-pdo-sqlite --enable-mbstring --enable-bcmath \
      --enable-pcntl --enable-sockets --enable-ftp --enable-calendar --enable-exif \
      --disable-opcache-jit --disable-huge-code-pages --without-pcre-jit \
      php_cv_have_stack_limit=yes ac_cv_func_memfd_create=no
    make -j"$CORES"
    make INSTALL_ROOT="$out" install-cli install-pharcmd
  `,
  }),
);
