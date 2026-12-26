// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Ruby's garbage collector finds the objects C code is using by scanning the C
// stack, but WebAssembly keeps most of what is there in local variables, which
// nothing can scan. `wasm-opt --spill-pointers` stores them on the stack
// before each call. Ruby's makefile has POSTLINK for such a step, and runs it
// on miniruby too. --no-wasm-opt is for Clang: see the binaryen recipe.
//
// Extensions are linked into the program, because there is no dynamic loading.
// So is bigdecimal, the gem with C code that most others need. The other gems
// with C code that come with Ruby are left out, and typeprof, which needs one of
// them. So is fiddle, which only loads libraries, and continuation: callcc jumps
// back into C functions that have returned, and WebAssembly can't.
//
// Each fiber is a thread, from Ruby's own coroutine/pthread. HAVE_WORKING_FORK
// and CANNOT_FORK_WITH_PTHREAD together are Ruby's words for a machine that can
// start programs, but has no Process.fork. The JITs make machine code.
export default /* @__PURE__ */ lib.pkg(
  ({
    binaryen = pkgs.binaryen(),
    busybox = pkgs.busybox(),
    libyaml = pkgs.libyaml(),
    openssl = pkgs.openssl(),
    zlib = pkgs.zlib(),
  }) => ({
    name: "ruby",
    version: pin.version,
    description: "Object-oriented scripting language",
    license: "Ruby OR BSD-2-Clause",
    src: lib.source(pin, {
      patches: [
        host(new URL("./patches/asyncify-only-for-wasi.patch", import.meta.url)),
        host(new URL("./patches/spawn-without-fork.patch", import.meta.url)),
        host(new URL("./patches/no-mmap.patch", import.meta.url)),
        host(new URL("./patches/compact-without-page-protection.patch", import.meta.url)),
      ],
    }),
    buildDeps: [binaryen, libyaml, openssl.dev, zlib],
    // system(), backticks and pipes run /bin/sh.
    runtimeDeps: [busybox, openssl],
    outputs: { dev: true },
    cache: lib.ccache(),
    maxMemory: 1024 ** 3,
    // rb_cv_binary_elf: configure stops if a Linux program isn't ELF.
    // stack-size: what Ruby gives its threads. With more, deep recursion would
    // use up the engine's own stack before Ruby raises SystemStackError.
    build: `
    cd .bundle/gems
    cp -r bigdecimal-*/ext/bigdecimal ../../ext/
    cp -r bigdecimal-*/lib bigdecimal-*/bigdecimal.gemspec ../../ext/bigdecimal/
    for extension in */ext; do rm -r "\${extension%/ext}"; done
    rm -r typeprof-* ../specifications/typeprof-*
    cd ../..
    ./configure --prefix=/usr --disable-shared --disable-install-doc \
      --disable-yjit --disable-zjit --with-baseruby=no \
      --with-static-linked-ext --with-out-ext=win32,win32ole,fiddle,continuation \
      --with-coroutine=pthread --with-setjmp-type=setjmp rb_cv_binary_elf=wasm \
      optflags=-O2 debugflags= \
      cppflags="-DHAVE_WORKING_FORK=1 -DCANNOT_FORK_WITH_PTHREAD=1" \
      LDFLAGS="--no-wasm-opt -Wl,-z,stack-size=1048576" ||
      { tail -50 config.log; exit 1; }
    make -j"$CORES" POSTLINK='wasm-opt -g --spill-pointers -O2 -o $@ $@'
    make DESTDIR="$out" install
    mkdir -p "$dev/usr/lib"
    mv "$out/usr/include" "$dev/usr/"
    mv "$out"/usr/lib/*.a "$out/usr/lib/pkgconfig" "$dev/usr/lib/"
  `,
  }),
);
