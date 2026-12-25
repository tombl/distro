#!/bin/bash
# Downloads unmodified LLVM 22.1.8 and 23.1.8, and Emscripten's build of LLVM
# main at 55c7c8bb24eb, into $LLVM_DIR. About 3.5 GB of downloads.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
D=${LLVM_DIR:-$here/../../build/llvm}
mkdir -p "$D"/{r22,r23,main}
D=$(cd "$D" && pwd)
R=https://github.com/llvm/llvm-project/releases/download
E=https://storage.googleapis.com/webassembly/emscripten-releases-builds/linux
keep=('*/bin/clang-[0-9]*' '*/bin/clang' '*/bin/clang++' '*/bin/lld' '*/bin/wasm-ld'
  '*/bin/llc' '*/bin/opt' '*/lib/clang/*/include/*')
curl -fsSL $R/llvmorg-22.1.8/LLVM-22.1.8-Linux-X64.tar.xz | xz -T0 -dc |
  tar x -C "$D/r22" --strip-components=1 --wildcards "${keep[@]}"
curl -fsSL $R/llvmorg-23.1.8/LLVM-23.1.8-Linux-X64.tar.zst | zstd -dc --long=31 |
  tar x -C "$D/r23" --strip-components=1 --wildcards "${keep[@]}"
curl -fsSL $E/e6e48834e069bc4a97bd7107e3fdda334c389d2b/wasm-binaries.tar.xz | xz -T0 -dc |
  tar x -C "$D/main" --strip-components=1
cat > "$D/emconfig" <<END
LLVM_ROOT='$D/main/bin'
BINARYEN_ROOT='$D/main'
NODE_JS='$(command -v node)'
CACHE='$D/emcache'
END
# The first link builds Emscripten's runtime, whose headers every compiler uses.
EM_CONFIG=$D/emconfig "$D/main/emscripten/em++" -fwasm-exceptions "$here/small.cc" -o "$D/small.js"
