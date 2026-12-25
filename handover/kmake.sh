#!/bin/sh
# usage: kmake.sh <srcdir> <outdir> [targets]: out-of-tree kernel build with the distro recipe's tools
cd /home/user/workspace/repo
exec nix develop .#linux -c bash -c '
src=$1; out=$2; shift 2; mkdir -p "$out"
hostcc=$(printf %s "$buildPhase" | grep -o "/nix/store/[^ ]*/bin/clang" | head -1)
m() { command make -C "$src" O="$out" -j8 HOSTCC=$hostcc "$@"; }
[ -f "$out/.config" ] || m defconfig
m ${@:-vmlinux.wasm}' bash "$@"
