#!/usr/bin/env bash
# usage: kbuild.sh name=commit ...   builds each into /home/user/workspace/kernels/name.wasm
set -e
mkdir -p /home/user/workspace/kernels
cd /home/user/workspace/wt/kbuild
export KBUILD_BUILD_USER=nixbld KBUILD_BUILD_HOST=localhost
for a in "$@"; do
  n=${a%%=*}; c=${a#*=}
  git checkout -q --detach "$c"
  export KBUILD_BUILD_VERSION=$(git rev-parse --short=8 HEAD)
  make -j8 HOSTCC=/nix/store/aa0fqrgffl8ijza9mmx9apxy973215wz-clang-wrapper-22.1.8/bin/clang defconfig >/dev/null
  s=$SECONDS
  make -j8 HOSTCC=/nix/store/aa0fqrgffl8ijza9mmx9apxy973215wz-clang-wrapper-22.1.8/bin/clang vmlinux.wasm > /home/user/workspace/kernels/$n.log 2>&1 || { echo "FAIL $n"; grep -n -i 'error' /home/user/workspace/kernels/$n.log | head; exit 1; }
  cp vmlinux.wasm /home/user/workspace/kernels/$n.wasm
  echo "built $n $(git rev-parse --short=12 HEAD) $((SECONDS-s))s warnings-in-arch=$(grep -c 'arch/wasm.*warning' /home/user/workspace/kernels/$n.log)"
done
