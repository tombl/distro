// SPDX-License-Identifier: MIT

import { file, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The release has no configure script. Its files for Meson can make a static
// server, which is what works here, but without the modules for TLS and Lua. So
// this has a list of modules, and the answers Meson would find, without fork()
// and mmap(): lighttpd then runs in the foreground, as one process, and starts
// CGI programs with posix_spawn().
//
// Of the libraries that Alpine and Debian both use, Brotli, LDAP and DBI aren't
// packaged.
const HAVE = `
CHROOT CLOCK_GETTIME COPY_FILE_RANGE CRYPT CRYPT_H CRYPT_R EPOLL_CTL EXPLICIT_BZERO GETENTROPY
GETOPT_H GETLOADAVG GETRANDOM GETRLIMIT GETUID GMTIME_R INET_ATON INET_PTON INOTIFY_INIT
INTTYPES_H IPV6
JRAND48 LIBCRYPT LIBSSL LIBZ LINUX_RANDOM_H LOCALTIME_R LSTAT LUA_H MALLOC_H MEMPCPY MKOSTEMP
OPENSSL_SSL_H PCRE PCRE2_H PIPE2 POLL POLL_H POSIX_SPAWN
POSIX_SPAWN_FILE_ACTIONS_ADDFCHDIR_NP PREAD PREADV PWD_H PWRITE PWRITEV
SENDFILE SIGACTION SIGNAL SOCKLEN_T SPAWN_H SPLICE SRANDOM STDINT_H STDLIB_H STRERROR_R
STRINGS_H STRUCT_TM_GMTOFF SYSLOG_H SYS_EPOLL_H SYS_INOTIFY_H SYS_POLL_H SYS_PRCTL_H SYS_RANDOM_H
SYS_RESOURCE_H SYS_SENDFILE_H SYS_TIME_H SYS_UIO_H SYS_UN_H SYS_WAIT_H TIMEGM UNISTD_H
WEAK_SYMBOLS WRITEV ZLIB_H ZSTD ZSTD_H`;

// Not webdav, which needs libxml2, and doesn't link without mmap().
const MODULES = `
access accesslog ajp13 alias auth authn_file cgi deflate dirlisting evhost expire extforward
fastcgi h2 indexfile magnet openssl proxy redirect rewrite scgi setenv simple_vhost sockproxy ssi
staticfile status userdir vhostdb wstunnel`;

const words = (list: string) => list.trim().split(/\s+/);

const CONFIG = `
${words(HAVE)
  .map((name) => `#define HAVE_${name} 1`)
  .join("\n")}
#define LIGHTTPD_STATIC 1
#define SIZEOF_LONG 4
#define SIZEOF_OFF_T 8
#define PACKAGE_NAME "lighttpd"
#define PACKAGE_VERSION "${pin.version}"
#define LIGHTTPD_VERSION_ID 0x${pin.version
  .split(".")
  .map((part) => Number(part).toString(16).padStart(2, "0"))
  .join("")}
#define LIBRARY_DIR "/usr/lib/lighttpd"
#define SBIN_DIR "/usr/bin"
`;

const MODULE_SOURCES = [
  ...words(MODULES)
    .filter((name) => name !== "h2")
    .map((name) => `mod_${name}.c`),
  "mod_auth_api.c",
  "mod_vhostdb_api.c",
  "h2.c",
  "ls-hpack/lshpack.c",
  "algo_xxhash.c",
  "mod_magnet_cache.c",
  "algo_hmac.c",
];

// sources.mk has Automake's lists of the server's own files.
const MAKEFILE = `
include sources.mk
OBJECTS = $(patsubst %.c,%.o,$(common_src) $(src) ${MODULE_SOURCES.join(" ")})
lighttpd: $(sort $(OBJECTS))
	cc -o $@ $^ -lssl -lcrypto -lpcre2-8 -lz -lzstd -llua -lm -lcrypt
%.o: %.c configparser.c
	cc -O2 -DHAVE_CONFIG_H -D_GNU_SOURCE -D_FILE_OFFSET_BITS=64 -I. -c -o $@ $<
configparser.c: configparser.y lempar.c lemon
	./lemon -q configparser.y
lemon: lemon.c
	cc -O2 -o $@ lemon.c
`;

export default /* @__PURE__ */ lib.pkg(
  ({
    lua = pkgs.lua(),
    openssl = pkgs.openssl(),
    pcre2 = pkgs.pcre2(),
    zlib = pkgs.zlib(),
    zstd = pkgs.zstd(),
  }) => ({
    name: "lighttpd",
    version: pin.version,
    description: "Small, fast web server",
    license: "BSD-3-Clause",
    src: tree({
      "/": lib.source(pin),
      "/src/config.h": file(CONFIG),
      "/src/plugin-static.h": file(
        words(MODULES)
          .map((name) => `PLUGIN_INIT(mod_${name})\n`)
          .join(""),
      ),
      "/src/Makefile": file(MAKEFILE),
    }),
    buildDeps: [lua.dev, openssl.dev, pcre2.dev, zlib, zstd.dev],
    cache: lib.ccache(),
    build: `
    cd src
    awk '/^common_src=|^src =/ { on = 1 } on { print } on && !/\\\\$/ { on = 0 }' \
      Makefile.am > sources.mk
    make -j"$CORES" lighttpd
    install -Dm755 lighttpd "$out/usr/bin/lighttpd"
  `,
  }),
);
