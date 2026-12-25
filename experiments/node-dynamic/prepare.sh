#!/usr/bin/env bash
# Fetches the toolchain and the sources into ~/nodebuild, which every script here
# uses, and makes a patched Node tree for each mode.
set -euo pipefail
here=$(dirname "$(readlink -f "$0")")
recipe=$(git -C "$here" rev-parse --show-toplevel)/packages/lowland/src/pkgs/node
n=$HOME/nodebuild
mkdir -p "$n/share"
for name in sdk nodejs lowland root openssl openssl-pic zlib zlib-pic libcxx musl-loader; do
  nix build -f "$here/deps.nix" -o "$n/$name" "$name"
done
curl -sSfL -o "$n/node.tar.xz" https://nodejs.org/dist/v26.15.1/node-v26.15.1.tar.xz
[ "$(openssl dgst -sha256 -binary "$n/node.tar.xz" | base64)" = 2MVkA//vtlQDNVQesDJho7sQetpvT1eYs5iQ81VW4fc= ]
for mode in static dynamic nopic icu; do
  mkdir "$n/$mode"
  tar -xf "$n/node.tar.xz" -C "$n/$mode" --strip-components=1
  for patch in "$recipe"/patches/*.patch "$here"/{llhttp,icu}.patch; do
    patch -s -d "$n/$mode" -p1 --no-backup-if-mismatch <"$patch"
  done
  cp -r "$recipe/src/." "$n/$mode/"
done
cp -r "$here"/tests/* "$recipe"/tests/*.mjs "$n/share/"
