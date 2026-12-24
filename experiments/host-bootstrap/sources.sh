#!/usr/bin/env bash
# Export only the subtrees used here, from existing checkouts of the two forks.
set -euo pipefail
git -C "${LINUX:-/x/src/github.com/tombl/linux}" archive \
  dd1e8df303618b65022411c313bd68305cd54dc5 Makefile Kbuild arch/wasm include scripts tools/include > "$1/linux.tar"
git -C "${LLVM:-/x/src/github.com/tombl/llvm-project}" archive \
  847ef69908377bbe25d4728ecbab5e4d5c90a417 llvm clang lld cmake third-party runtimes libunwind libcxxabi libcxx compiler-rt libc \
  ':(exclude)llvm/test' ':(exclude)clang/test' ':(exclude)libcxx/test' ':(exclude)lld/test' | gzip -1 > "$1/llvm.tgz"
# Only the previous BusyBox comparison uses the older compiler-rt subset.
if [[ ${2:-} == busybox ]]; then
  git -C "${LLVM:-/x/src/github.com/tombl/llvm-project}" archive \
    6b041328fe840f222095dc35aa759534d42ba24d compiler-rt/lib/builtins third-party/siphash/include > "$1/rt.tar"
fi
