// SPDX-License-Identifier: MIT

import { file, merge, tree } from "../../build/index.ts";
import { caCertificates } from "../ca-certificates/recipe.ts";
import { patched, pkg, source } from "../lib/index.ts";
import { lua } from "../lua/recipe.ts";
import { openssl } from "../openssl/recipe.ts";
import { zlib } from "../zlib/recipe.ts";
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
	sed -e 's,@EXEC_DIR@,/,' -e 's,@LIB_DIR@,/lib,' -e 's,@INCLUDE_DIR@,/include,' \\
	  -e "s,@VERSION@,$$(cat SOVERSION)," $< > $@
install: all
	install -Dt "$(DESTDIR)/bin" apk
	install -Dm644 -t "$(DESTDIR)/include/apk" $(filter-out $(private),$(wildcard src/*.h))
	install -Dm644 -t "$(DESTDIR)/lib" libapk.a
	install -Dm644 -t "$(DESTDIR)/lib/pkgconfig" apk.pc
	install -Dm644 -t "$(DESTDIR)/share/bash-completion/completions" _apk
`;

export const apkTools = pkg(() => ({
  name: "apk-tools",
  version: pin.version,
  description: "Package manager",
  license: "GPL-2.0-only",
  // HTTPS repositories are checked against the system's certificates.
  dependencies: [caCertificates],
  source: merge(
    patched(source(pin), [
      file(new URL("./patches/callback-clone.patch", import.meta.url)),
      file(new URL("./patches/no-mmap.patch", import.meta.url)),
    ]),
    // GNU make prefers this name to the release's Makefile.
    tree({ "/GNUmakefile": file(MAKEFILE) }),
  ),
  buildDependencies: [lua, openssl, zlib],
  build: `
    make -j$(nproc)
    make DESTDIR=/out install
  `,
}));
