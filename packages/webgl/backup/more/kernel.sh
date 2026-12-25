#!/bin/bash
# Incremental kernel build into /home/user/src/kbuild, then into packages/lowland
cd /home/user/workspace/repos/linux
nix develop /home/user/workspace/repo#linux -c bash -c '
  HOSTCC=$(ls -d /nix/store/*clang-wrapper-22*/bin/clang | head -1)
  m() { make -j4 O=/home/user/src/kbuild HOSTCC=$HOSTCC "$@"; }
  [ -f /home/user/src/kbuild/.config ] || m defconfig
  m vmlinux.wasm' && install -m644 /home/user/src/kbuild/vmlinux.wasm /home/user/workspace/repo/packages/lowland/
echo "exit $?"
