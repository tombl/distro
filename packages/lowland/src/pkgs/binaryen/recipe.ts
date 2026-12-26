// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Only wasm-opt, which programs with a conservative garbage collector need for
// `--spill-pointers`. A patch makes that pass spill 64-bit values too, because
// LLVM copies a struct of two pointers as one.
//
// Clang runs any wasm-opt on PATH after it links with -O, and that drops the
// names --spill-pointers finds the stack pointer by. So a package that has
// this in its buildDeps links with --no-wasm-opt.
//
// Upstream builds with CMake, for which there is no recipe. This makefile does
// what its lists do for this one program, without BUILD_LLVM_DWARF. Outlining
// needs a part of LLVM, and upstream's own switch for that leaves it out.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "binaryen",
  version: pin.version,
  description: "Optimizer for WebAssembly programs",
  license: "Apache-2.0",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/spill-pointers-i64.patch", import.meta.url))],
  }),
  cache: lib.ccache(),
  maxMemory: 2 ** 32,
  build: `
    echo '#define PROJECT_VERSION "${pin.version}"' > config.h
    {
      sed '/@WASM_INTRINSICS_EMBED@/,$d' src/passes/WasmIntrinsics.cpp.in
      od -An -v -tx1 src/passes/wasm-intrinsics.wat | sed 's/ \\(..\\)/0x\\1,/g'
      echo 0x00
      sed '1,/@WASM_INTRINSICS_EMBED@/d' src/passes/WasmIntrinsics.cpp.in
    } > src/passes/WasmIntrinsics.cpp
    rm src/passes/Outlining.cpp src/passes/hash-stringify-walker.cpp src/support/suffix_tree*.cpp
    cat > Makefile <<'END'
dirs = analysis asmjs cfg emscripten-optimizer interpreter ir parser passes support tools/fuzzing wasm
objects = $(patsubst %.cpp,%.o,$(foreach dir,$(dirs),$(wildcard src/$(dir)/*.cpp)) src/tools/wasm-opt.cpp)
wasm-opt: $(objects)
	c++ -O2 -o $@ $^
%.o: %.cpp
	c++ -std=c++20 -O2 -DNDEBUG -DSKIP_OUTLINING -D_GNU_SOURCE -fno-rtti -I. -Isrc -Ithird_party/FP16/include -c -o $@ $<
END
    make -j"$CORES"
    install -Dm755 wasm-opt "$out/usr/bin/wasm-opt"
  `,
}));
