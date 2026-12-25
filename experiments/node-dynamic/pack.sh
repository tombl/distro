#!/bin/sh
# usage: pack.sh OUTPUT.tar.xz
# Packs the dynamic Node with the libraries it needs, to unpack over a guest's root.
# Also leaves a stripped program of each mode in ~/nodebuild/share, for the tests.
set -eu
n=$HOME/nodebuild
for mode in static nopic dynamic; do
  [ -e "$n/$mode/out/Release/node" ] || continue
  # A full strip would break a program with dynamic linking.
  "$n/sdk/bin/wasm32-unknown-linux-musl-strip" --strip-debug -o "$n/share/node-$mode" "$n/$mode/out/Release/node"
done
rm -rf "$n/pack" && mkdir -p "$n/pack/usr/bin" "$n/pack/lib"
install -m755 "$n/share/node-dynamic" "$n/pack/usr/bin/node"
install -m755 "$n"/musl-loader/lib/*.so.1 "$n"/libcxx/lib/*.so.1 "$n/pack/lib/"
tar -C "$n/pack" --sort=name --owner=0 --group=0 -cf - . | xz -T0 -6 >"$1"
