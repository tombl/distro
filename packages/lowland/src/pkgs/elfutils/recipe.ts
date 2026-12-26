// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The tools have the names other systems give them, such as eu-readelf, beside
// LLVM's. libelf and libdw are in `dev`.
export default /* @__PURE__ */ lib.pkg(
  ({
    argpStandalone = pkgs.argpStandalone(),
    m4 = pkgs.m4(),
    muslFts = pkgs.muslFts(),
    muslObstack = pkgs.muslObstack(),
    pkgconf = pkgs.pkgconf(),
    xz = pkgs.xz(),
    zlib = pkgs.zlib(),
  }) => ({
    name: "elfutils",
    version: pin.version,
    description: "Read, check and change ELF files and their debugging information",
    // The tools are under the first, and the libraries under the other two.
    license: "GPL-3.0-or-later AND (GPL-2.0-or-later OR LGPL-3.0-or-later)",
    src: lib.source(pin, {
      patches: [
        host(new URL("./patches/no-mmap.patch", import.meta.url)),
        host(new URL("./patches/strings-long-files.patch", import.meta.url)),
        host(new URL("./patches/fnmatch.patch", import.meta.url)),
        host(new URL("./patches/static-tools.patch", import.meta.url)),
      ],
    }),
    buildDeps: [argpStandalone, m4, muslFts, muslObstack, pkgconf, xz.dev, zlib],
    outputs: { dev: { runtimeDeps: [muslFts, muslObstack, xz.dev, zlib] } },
    cache: lib.ccache(),
    // Without the client and server that find debugging information on the
    // network. The makefiles have no way to leave out the shared libraries, and
    // the objects for them, so each library is built and installed by name. The
    // C++ demangler, which configure looks for in libstdc++, is in libc++abi.
    build: `
    ac_cv_lib_stdcpp___cxa_demangle=yes ./configure --prefix=/usr --program-prefix=eu- --enable-static-tools \
      --enable-deterministic-archives --disable-symbol-versioning \
      --disable-debuginfod --disable-libdebuginfod --without-bzlib --without-zstd
    make -j"$CORES" -C lib
    for library in elf cpu ebl dwelf dwfl dwfl_stacktrace; do
      make -j"$CORES" -C lib$library lib$library.a
    done
    make -j"$CORES" -C backends libebl_backends.a
    make -j"$CORES" -C libdw libdw.a
    make -j"$CORES" -C libasm libasm.a
    make -j"$CORES" -C src demanglelib=-lc++abi
    make -C src demanglelib=-lc++abi DESTDIR="$out" install
    for library in elf dw dwelf dwfl dwfl_stacktrace asm; do
      make -C lib$library DESTDIR="$dev" install-data
    done
    for library in elf dw asm; do
      install -Dm644 lib$library/lib$library.a "$dev/usr/lib/lib$library.a"
    done
    make -C config DESTDIR="$dev" install
    make -C doc DESTDIR="$out" install-man1
    make -C doc DESTDIR="$dev" install-man3
    # What isn't built, and a script for the debugging information of kernel modules.
    rm "$out"/usr/share/man/man1/*stackprof* "$out"/usr/share/man/man1/debuginfod* \
      "$dev"/usr/share/man/man3/debuginfod* "$out/usr/bin/eu-make-debug-archive"
  `,
  }),
);
