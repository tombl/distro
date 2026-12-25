#!/usr/bin/env bash
# kbuild.sh SRC OUT [make args]: distro's kernel recipe, outside Nix's sandbox.
# Run under `nix develop .#linux`. WASM_LD overrides the linker.
set -eu
PATH=$PATH:/nix/store/f1qp95r8la2y54ldh5v53a7ch8xblqh6-wabt-1.0.41/bin
SRC=$1 OUT=$2; shift 2
export KBUILD_BUILD_USER=nixbld KBUILD_BUILD_HOST=localhost KBUILD_BUILD_VERSION=1 KBUILD_BUILD_TIMESTAMP=2026-12-25
CC22=$(ls -d /nix/store/*-clang-wrapper-22*/bin/clang | head -1)
mkdir -p "$OUT"
M=(make -C "$SRC" O="$OUT" -j"${J:-8}" HOSTCC="$CC22" ${WASM_LD:+LD=$WASM_LD})
[ -f "$OUT/.config" ] || "${M[@]}" defconfig
"${M[@]}" "${@:-vmlinux.wasm}"
