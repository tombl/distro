#!/bin/bash
# Usage: build-kernels.sh <linux tree> <out dir> <branch>...   Run in `nix develop .#linux`.
# Builds each branch's defconfig as the Nix recipe does, reusing objects, and records sizes.
set -eo pipefail
tree=$1 out=$2; shift 2
export HOSTCC=/nix/store/aa0fqrgffl8ijza9mmx9apxy973215wz-clang-wrapper-22.1.8/bin/clang
export KBUILD_BUILD_USER=nixbld KBUILD_BUILD_HOST=localhost KBUILD_BUILD_VERSION=1 KBUILD_BUILD_TIMESTAMP=2026-12-25
mkdir -p "$out"; cd "$tree"
for b in "$@"; do
  name=${b##*/}; start=$SECONDS
  git checkout -q --detach "$b"
  make -s HOSTCC=$HOSTCC defconfig >/dev/null
  make -s HOSTCC=$HOSTCC savedefconfig
  diff arch/wasm/configs/defconfig defconfig >"$out/$name.defconfig-diff" && echo "$name defconfig: canonical" || echo "$name defconfig: DIFFERS"
  rm -f defconfig
  make -j4 HOSTCC=$HOSTCC vmlinux.wasm >"$out/$name.log" 2>&1 || { echo "FAILED $name"; grep -m5 -B2 -A8 'error' "$out/$name.log"; exit 1; }
  cp vmlinux.wasm "$out/$name.wasm"; cp .config "$out/$name.config"
  echo "$name $(git rev-parse --short=12 HEAD) raw=$(stat -c%s "$out/$name.wasm") brotli=$(node -e 'const z=require("zlib"),f=require("fs");process.stdout.write(String(z.brotliCompressSync(f.readFileSync(process.argv[1]),{params:{[z.constants.BROTLI_PARAM_QUALITY]:11,[z.constants.BROTLI_PARAM_LGWIN]:24}}).length))' "$out/$name.wasm") warnings=$(grep -c warning: "$out/$name.log" || true) took=$((SECONDS-start))s" | tee -a "$out/sizes.txt"
done
echo ALL DONE
