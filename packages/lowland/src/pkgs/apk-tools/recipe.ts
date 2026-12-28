// SPDX-License-Identifier: MIT

import { file, host, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import { pkg } from "../lib/pkg.ts";
import { source } from "../lib/source.ts";
import pin from "./source.json" with { type: "json" };

// Meson, the maintained build system, needs Python, and the old makefiles only
// link shared libraries. libfetch is bundled. The help text and shell
// completion are generated from the manual pages. Left out: zstd, the other
// cryptography and download backends, and the language bindings.
const MAKEFILE = `
CPPFLAGS = -D_GNU_SOURCE -D_FILE_OFFSET_BITS=64 -DNEED_MEMFD_CREATE \\
  -Iportability -Ilibfetch -Isrc -DAPK_VERSION='"${pin.version}"' -DAPK_CONFIG_ARCH='"wasm32"' \\
  -DCA_CERT_FILE='"/etc/apk/ca.pem"' -DCA_CRL_FILE='"/etc/apk/crl.pem"' \\
  -DCLIENT_CERT_FILE='"/etc/apk/cert.pem"' -DCLIENT_KEY_FILE='"/etc/apk/cert.key"'
CFLAGS = -O2 -std=gnu11 -Wall

program = src/apk.c src/applet.c $(wildcard src/app_*.c)
omitted = $(patsubst %,src/%.c,apk-static crypto_mbedtls io_url_wget io_zstd template)
library = $(filter-out $(program) $(omitted),$(wildcard src/*.c)) \\
  $(patsubst %,libfetch/%.c,common fetch http openssl-compat)
private = $(patsubst %,src/%.h,apk_adb apk_applet apk_arch apk_nproc apk_process apk_xattr help)
manual = $(wildcard doc/apk*.8.scd)
genhelp = LUA_PATH='src/?.lua' lua src/genhelp.lua

all: apk libapk.a apk.pc _apk
apk: $(program:.c=.o) libapk.a
	cc -o $@ $^ -lssl -lcrypto -lz
libapk.a: $(library:.c=.o)
	ar rcs $@ $^
$(program:.c=.o): src/help.h
src/help.h: $(manual)
	$(genhelp) $^ > $@
_apk: $(manual)
	$(genhelp) --format=bash $^ > $@
apk.pc: src/apk.pc.in
	sed -e 's,@EXEC_DIR@,/usr,' -e 's,@LIB_DIR@,/usr/lib,' -e 's,@INCLUDE_DIR@,/usr/include,' \\
	  -e "s,@VERSION@,$$(cat SOVERSION)," $< > $@
install: all
	install -Dt "$(DESTDIR)/usr/bin" apk
	install -Dm644 -t "$(DESTDIR)/usr/include/apk" $(filter-out $(private),$(wildcard src/*.h))
	install -Dm644 -t "$(DESTDIR)/usr/lib" libapk.a
	install -Dm644 -t "$(DESTDIR)/usr/lib/pkgconfig" apk.pc
	install -Dm644 -t "$(DESTDIR)/usr/share/bash-completion/completions" _apk
`;

export default /* @__PURE__ */ pkg(
  ({
    caCertificates = pkgs.caCertificates(),
    lua = pkgs.lua(),
    openssl = pkgs.openssl(),
    zlib = pkgs.zlib(),
  }) => ({
    name: "apk-tools",
    version: pin.version,
    description: "Package manager",
    license: "GPL-2.0-only",
    src: tree({
      "/": source(pin, {
        patches: [
          host(new URL("./patches/callback-clone.patch", import.meta.url)),
          host(new URL("./patches/no-mmap.patch", import.meta.url)),
        ],
      }),
      // GNU make prefers this name to the release's Makefile.
      "/GNUmakefile": file(MAKEFILE),
    }),
    buildDeps: [lua, openssl.dev, zlib],
    outputs: { dev: { runtimeDeps: [openssl.dev, zlib] } },
    // HTTPS repositories are checked against the system's trust store.
    runtimeDeps: [caCertificates],
    build: `
      make -j"$CORES"
      make DESTDIR="$out" install
      mkdir -p "$dev/usr"
      mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
    `,
  }),
);
