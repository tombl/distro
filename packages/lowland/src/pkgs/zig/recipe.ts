// SPDX-License-Identifier: MIT

import { host, select } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Zig ships its bootstrap compiler as WASI and a C program to translate it.
// Keep this step cached when the patches to the compiler change.
const zig1 = /* @__PURE__ */ lib.pkg(() => ({
  name: "zig1",
  version: pin.version,
  description: "Bootstrap compiler for Zig",
  license: "MIT",
  src: select(lib.source(pin), "/stage1"),
  maxMemory: 2 ** 32,
  build: `
    cc -O1 wasm2c.c -o wasm2c
    ./wasm2c zig1.wasm zig1.c
    mkdir -p "$out/usr/bin"
    cc -O1 -fno-strict-aliasing zig1.c wasi.c -Wl,-z,stack-size=67108864 -o "$out/usr/bin/zig1"
  `,
}));

// Follow bootstrap.c, which itself needs fork. The bootstrap compiler emits
// C, but the installed compiler emits LLVM bitcode for the system Clang.
export default /* @__PURE__ */ lib.pkg(({ clang = pkgs.clang() }) => ({
  name: "zig",
  version: pin.version,
  description: "Zig compiler and standard library for wasm32 Linux",
  license: "MIT",
  src: lib.source(pin, {
    patches: [
      host(new URL("./patches/musl.patch", import.meta.url)),
      host(new URL("./patches/clang.patch", import.meta.url)),
    ],
  }),
  buildDeps: [zig1()],
  runtimeDeps: [clang],
  maxMemory: 2 ** 32,
  build: `
    # Use the kernel's numbers, exposing only time64 when both forms exist.
    awk '/^#define SYS_/ { name = substr($2, 5); names[++n] = name; calls[name] = $2 }
      END {
        print "#include <sys/syscall.h>"
        print "pub const SYS = enum(usize) {"
        for (i = 1; i <= n; i++) {
          name = names[i]
          if (name == "syscalls" || name == "arch_specific_syscall") continue
          if ((name "_time64") in calls || (name "64") in calls) continue
          print (name == "_llseek" ? "llseek" : name) " = " calls[name] ","
        }
        print "};"
      }' /usr/include/bits/syscall.h > syscalls.c
    cc -E -P syscalls.c > lib/std/os/linux/wasm32-syscalls.zig

    sed -e 's/@RESOLVED_ZIG_VERSION@/${pin.version}/' -e 's/have_llvm = true/have_llvm = false/' \
      -e 's/dev = .core/dev = .llvm/' stage1/config.zig.in > config.zig
    zig1 lib build-exe -ofmt=c -lc -OReleaseSmall -target wasm32-linux-musl \
      -mcpu generic+atomics+bulk_memory+mutable_globals+sign_ext+exception_handling \
      -fno-single-threaded --name zig -femit-bin=zig.c --dep build_options \
      -Mroot=src/main.zig -Mbuild_options=config.zig
    zig1 lib build-obj -ofmt=c -lc -OReleaseSmall -target wasm32-linux-musl \
      --name compiler_rt -femit-bin=compiler_rt.c -Mroot=lib/compiler_rt.zig

    mkdir -p "$out/usr/bin" "$out/usr/lib/zig/prebuilt"
    cc -Istage1 -O1 -fno-strict-aliasing -c compiler_rt.c -o compiler_rt.o
    ar rcs "$out/usr/lib/zig/prebuilt/libcompiler_rt.a" compiler_rt.o
    # One translation unit exceeds Clang's 4 GiB address space. zig1 emits
    # declarations before definitions. Share the declarations, put
    # the data in the first file and split only at function boundaries.
    awk '
      !part && /^static .* = / && !/zig_errorName/ { part = 1 }
      # The C backend loses the import name. Restore the kernel ABI.
      /^zig_extern uint32_t syscall[(]/ {
        print "__attribute__((import_module(\\"linux\\"), import_name(\\"syscall\\")))" > "decls.h"
      }
      !part {
        if (/^[a-z].*;$/ && !/ = /) sub(/static /, "ZIG_DECL ")
        print > "decls.h"
        next
      }
      lines > 550000 && /^[a-z].*[)] [{]$/ { part++; lines = 0 }
      /^[a-z]/ { sub(/static /, "") }
      /^[a-z].* = / { print > "part1.c"; next }
      { print > ("part" part ".c"); lines++ }
    ' zig.c
    decl=
    for part in part*.c; do
      cc -Istage1 -fno-strict-aliasing -Dsyscall=__wasm_syscall -DZIG_DECL=$decl \
        -include decls.h -c "$part" -o "$part.o"
      decl=extern
    done
    cc -Wl,-z,stack-size=67108864 part*.o compiler_rt.o -o "$out/usr/bin/zig"
    cp -r lib/std lib/compiler lib/compiler_rt lib/compiler_rt.zig lib/ubsan_rt.zig lib/zig.h lib/init "$out/usr/lib/zig/"
  `,
}));
