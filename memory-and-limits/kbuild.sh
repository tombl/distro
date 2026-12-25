#!/bin/sh
# usage: kbuild.sh <commit-ish>:<name>...; builds each in tree, incrementally, into /home/user/kb/<name>/vmlinux.wasm
# run through kb.sh, which provides the toolchain
cd /home/user/kb/src
export KBUILD_BUILD_USER=nixbld KBUILD_BUILD_HOST=localhost KBUILD_BUILD_VERSION=1 KBUILD_BUILD_TIMESTAMP=2026-12-25
m() { make -j8 HOSTCC="$HOSTCC_BIN" "$@"; }
for a in "$@"; do
  n=${a#*:}; mkdir -p ../$n; git checkout -q --detach "${a%%:*}" || exit 1
  m defconfig >/dev/null 2>&1; m vmlinux.wasm >../$n/log 2>&1 || { grep -E 'error|Error' -A5 ../$n/log | head -40; echo "FAILED $n"; continue; }
  cp vmlinux.wasm ../$n/; echo "built $n $(git rev-parse --short=12 HEAD) $(stat -c %s ../$n/vmlinux.wasm)"
done
