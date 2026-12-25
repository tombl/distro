#!/usr/bin/env bash
# build.sh QEMU OUT [aarch64|x86_64] [--enable-tcg-interpreter]: builds QEMU's user mode for a guest.
#   QEMU  upstream at 096b0687 with patches/qemu applied
#   CC    clang for wasm32-unknown-linux-musl; it must pass --import-table, --max-memory=4294967296
#         and -z stack-size=8388608 when linking, and its headers must have __NR_tmap
#   LLVM  the directory of llvm-ar and the rest
#   PKG_CONFIG_LIBDIR  static glib (with patches/glib-no-fork.patch), pcre2 and zlib for wasm32
set -euo pipefail
qemu=$(realpath "$1") out=$2 guest=${3:-aarch64}
shift $(($# < 3 ? $# : 3))
mkdir -p "$out"
cd "$out"
PKG_CONFIG=pkg-config AR=$LLVM/llvm-ar RANLIB=$LLVM/llvm-ranlib NM=$LLVM/llvm-nm \
  STRIP=$LLVM/llvm-strip OBJCOPY=$LLVM/llvm-objcopy \
  "$qemu/configure" --cc="$CC" --host-cc=cc --cxx=/bin/false --cross-prefix= \
  --target-list="$guest-linux-user" --static --without-default-features \
  --disable-werror --disable-pie --disable-stack-protector --disable-docs --disable-tools \
  --disable-system --disable-rust --extra-cflags="-O2 -Wno-everything" "$@"
ninja -j2 "qemu-$guest"
"$LLVM/llvm-strip" -o "qemu-$guest.stripped" "qemu-$guest"
