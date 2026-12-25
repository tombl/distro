#!/bin/bash
# Builds lld at tombl/llvm-project#9's head and runs all of wasm-ld's tests.
# Result: /tmp/lit9.log and /tmp/lit9.done. Run once, as an orb service.
[ -e /tmp/lit9.done ] && exec sleep infinity
set -e
W=/home/user/workspace/llvm-9
cd /home/user/workspace/repos/llvm-project
git fetch --quiet --depth 40 origin +refs/heads/lld/start-group:refs/remotes/origin/lld/start-group
[ -d $W ] || git worktree add --quiet --detach $W origin/lld/start-group
cd $W
[ -f build/build.ninja ] || cmake -S llvm -B build -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DLLVM_ENABLE_ASSERTIONS=ON -DLLVM_ENABLE_PROJECTS=lld \
  "-DLLVM_TARGETS_TO_BUILD=X86;WebAssembly" -DLLVM_INCLUDE_BENCHMARKS=OFF \
  -DLLVM_INCLUDE_EXAMPLES=OFF -DLLVM_ENABLE_ZSTD=OFF -DLLVM_ENABLE_LIBXML2=OFF
# Our fork builds only the wasm linker, so lld's own unit tests for the other
# linkers can't link. -k 0 builds everything else.
ninja -C build -k 0 lld-test-depends || true
set +e
git log --format='%H %s' -1 > /tmp/lit9.log
build/bin/llvm-lit -v lld/test/wasm >> /tmp/lit9.log 2>&1
echo "exit $?" > /tmp/lit9.done
exec sleep infinity
