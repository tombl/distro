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

export default /* @__PURE__ */ lib.pkg(
  ({
    pkgconf = pkgs.pkgconf(),
    zlib = pkgs.zlib(),
    openssl = pkgs.openssl(),
    curl = pkgs.curl(),
    sqlite3 = pkgs.sqlite3(),
    readline = pkgs.readline(),
    ncurses = pkgs.ncurses(),
    busybox = pkgs.busybox(),
  }) => ({
    name: "php",
    version: pin.version,
    description: "Scripting language for the web and the command line",
    license: "BSD-3-Clause",
    src: lib.patch(unpacked(), [host(new URL("./patches/wasm.patch", import.meta.url))]),
    buildDeps: [pkgconf, zlib, openssl.dev, curl.dev, sqlite3.dev, readline],
    runtimeDeps: [busybox, ncurses, openssl],
    cache: lib.ccache(),
    maxMemory: 1024 ** 3,
    build: `
    ./configure --prefix=/usr --sysconfdir=/etc/php --with-config-file-path=/etc/php \
      --without-pear --disable-cgi --disable-phpdbg \
      --without-libxml --disable-dom --disable-simplexml --disable-xml \
      --disable-xmlreader --disable-xmlwriter \
      --with-zlib --with-openssl --with-curl --with-readline \
      --with-sqlite3 --with-pdo-sqlite --enable-mbstring --disable-mbregex \
      --enable-pcntl --enable-sockets --disable-opcache-jit --without-pcre-jit
    make -j"$CORES"
    make INSTALL_ROOT="$out" install
  `,
  }),
);
