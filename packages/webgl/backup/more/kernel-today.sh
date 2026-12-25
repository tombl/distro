#!/bin/bash
# kernel-today.sh OUT: builds ../repos/linux-today and copies vmlinux.wasm to OUT
cd /home/user/workspace/repos/linux-today
nix develop /home/user/workspace/repo#linux -c bash -c '
  HOSTCC=$(ls -d /nix/store/*clang-wrapper-22*/bin/clang | head -1)
  m() { make -j4 O=/home/user/src/kbuild-today HOSTCC=$HOSTCC "$@"; }
  m defconfig && m vmlinux.wasm' && install -D -m644 /home/user/src/kbuild-today/vmlinux.wasm $1
echo "exit $?"
