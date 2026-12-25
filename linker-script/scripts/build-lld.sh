#!/usr/bin/env bash
# Builds only lld (plus the tools its lit tests need) from ../repos/llvm-project.
set -eu
SRC=${1:-/home/user/workspace/repos/llvm-project}
B=${2:-/home/user/lld-build}
FLAKE=/home/user/workspace/repo
if [ ! -f "$B/build.ninja" ]; then
cmake -S "$SRC/llvm" -B "$B" -G Ninja -DCMAKE_BUILD_TYPE=Release \
 -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ \
 -DLLVM_ENABLE_PROJECTS=lld -DLLVM_TARGETS_TO_BUILD="${TARGETS:-WebAssembly}" \
 -DLLVM_ENABLE_ASSERTIONS="${ASSERTS:-ON}" -DLLVM_INCLUDE_BENCHMARKS=OFF -DLLVM_INCLUDE_EXAMPLES=OFF \
 -DLLVM_INCLUDE_DOCS=OFF -DLLVM_ENABLE_ZSTD=OFF -DLLVM_ENABLE_LIBXML2=OFF -DLLVM_ENABLE_TERMINFO=OFF
fi
shift 2 || true
ninja -C "$B" "$@"
