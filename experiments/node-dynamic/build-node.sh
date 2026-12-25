#!/usr/bin/env bash
# usage: build-node.sh static|nopic|dynamic
# Builds ~/nodebuild/$MODE, a Node tree with the patches of packages/node-regexp.
set -euo pipefail
export MODE=$1
here=$(dirname "$(readlink -f "$0")")
n=$HOME/nodebuild
export NODE_TREE=$n/$MODE CC=$here/cc CXX=$here/c++
sdk=$n/sdk/bin/wasm32-unknown-linux-musl
export AR=$sdk-ar RANLIB=$sdk-ranlib NM=$sdk-nm LINK=$here/c++
pic=; [ "$MODE" = dynamic ] && pic=-pic
cd "$NODE_TREE"
flags=(--fully-static)
[ "$MODE" = dynamic ] && flags=()
python3 ./configure.py --dest-os=linux --prefix=/usr "${flags[@]}" \
  --shared-openssl --shared-zlib --openssl-use-def-ca-store \
  --shared-openssl-includes="$n/openssl/include" --shared-openssl-libpath="$n/openssl$pic/lib" \
  --shared-zlib-includes="$n/zlib/include" --shared-zlib-libpath="$n/zlib$pic/lib" \
  --without-intl --without-inspector --without-amaro --without-ffi --without-lief \
  --without-node-snapshot --without-node-code-cache \
  --v8-disable-maglev --v8-disable-temporal-support --v8-disable-object-print \
  -Dv8_postmortem_support=0
time make -j"${JOBS:-$(nproc)}" -C out BUILDTYPE=Release V=0 node
