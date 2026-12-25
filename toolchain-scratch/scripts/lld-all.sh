#!/bin/bash
# In the llvm-9 worktree: merges llvm-project#7, #8, #9 and #11 locally (never pushed),
# rebuilds lld and runs wasm-ld's tests. Result: /tmp/litall.log, /tmp/litall.done.
[ -e /tmp/litall.done ] && exec sleep infinity
cd /home/user/workspace/llvm-9
cp -n build/bin/lld /tmp/lld-9 # wasm-ld of #9 alone
git checkout --quiet --detach origin/wip/linux-libraries
git -c user.name=x -c user.email=x@x merge --quiet -m tmp origin/lld/start-group &&
git -c user.name=x -c user.email=x@x merge --quiet -m tmp origin/support/unmapped-output || { echo "merge failed" > /tmp/litall.done; exec sleep infinity; }
ninja -C build -k 0 lld-test-depends > /tmp/litall-build.log 2>&1
build/bin/llvm-lit -v lld/test/wasm > /tmp/litall.log 2>&1
echo "exit $?" > /tmp/litall.done
exec sleep infinity
