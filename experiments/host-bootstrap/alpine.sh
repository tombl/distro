#!/usr/bin/env bash
# Reconstruct the Linux/x86_64 tool root from pinned Alpine 3.24 payloads.
set -euo pipefail
umask 022
pins="$(realpath "$(dirname "$0")/alpine.sha256")"
mkdir -p "$1/apks"
cd "$1"
mkdir alpine
while read -r hash apk; do
  if [[ ! -f apks/$apk ]]; then
    curl -fLsS --retry 3 "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/$apk" -o "apks/$apk.tmp"
    mv "apks/$apk.tmp" "apks/$apk"
  fi
  echo "$hash  apks/$apk" | sha256sum -c --quiet
  # APK v2 has concatenated tar streams. Skip metadata and maintainer scripts.
  tar --ignore-zeros --warning=no-unknown-keyword --no-same-owner --exclude='.*' -xzf "apks/$apk" -C alpine
done < "$pins"
cd alpine
while read -r path; do
  [[ -L $path || -e $path ]] || ln -s /bin/busybox "$path"
done < etc/busybox-paths.d/busybox

# Archive the subsets needed by headers_install and the builtins recipe.
cd ..
git -C "${LINUX:-/x/src/github.com/tombl/linux}" archive \
  dd1e8df303618b65022411c313bd68305cd54dc5 Makefile Kbuild arch/wasm include scripts tools/include > linux.tar
git -C "${LLVM:-/x/src/github.com/tombl/llvm-project}" archive \
  6b041328fe840f222095dc35aa759534d42ba24d compiler-rt/lib/builtins third-party/siphash/include > rt.tar
