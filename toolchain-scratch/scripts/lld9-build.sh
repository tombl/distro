#!/bin/sh
# Builds lld from the llvm-9 worktree (tombl/llvm-project#9) with its test tools.
set -e
cd /home/user/workspace/llvm-9
[ -f build/build.ninja ] || cmake -S llvm -B build -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DLLVM_ENABLE_ASSERTIONS=ON -DLLVM_ENABLE_PROJECTS=lld \
  "-DLLVM_TARGETS_TO_BUILD=X86;WebAssembly" -DLLVM_INCLUDE_BENCHMARKS=OFF \
  -DLLVM_INCLUDE_EXAMPLES=OFF -DLLVM_ENABLE_ZSTD=OFF -DLLVM_ENABLE_LIBXML2=OFF
exec ninja -C build -j "${JOBS:-14}" "$@"
