#!/usr/bin/env bash
# The compiler of the Node build, called as cc or c++. MODE chooses the build:
#   static   as Node's own build files have it: -fPIE, linked with -static-pie
#   nopic    static, without position-independent code
#   dynamic  -fPIC, linked with -pie -rdynamic and the shared libc++
#   icu      dynamic, with a small ICU
# Programs that the build runs become scripts that run them in a Lowland guest.
set -euo pipefail
here=$(dirname "$(readlink -f "$0")")
driver=$HOME/nodebuild/sdk/bin/wasm32-unknown-linux-musl-$(basename "$0")
args=() out='' compile=
while [ $# -gt 0 ]; do
  case $1 in
  -c | -E | -S | -M | -MM) compile=1 args+=("$1") ;;
  -o) out=$2 args+=(-o "$2") && shift ;;
  # lld needs no groups, and WebAssembly has the atomics.
  -Wl,--start-group | -Wl,--end-group | -latomic) ;;
  -fPIE | -fPIC | -pie | -static-pie | -rdynamic) ;;
  *) args+=("$1") ;;
  esac
  shift
done
case $MODE in
static) pic=-fPIE ;;
nopic) pic=-fno-pie ;;
dynamic | icu) pic=-fPIC ;;
esac
if [ -n "$compile" ] || [ -z "$out" ]; then exec "$driver" $pic "${args[@]}"; fi

name=$(basename "$out")
limit=-Wl,--max-memory=2147483648
stack=-Wl,-z,stack-size=4194304
if [ "$name" = node ] && [ $pic = -fPIC ]; then
  exec "$driver" $pic -pie -rdynamic $limit "${args[@]}"
fi
tool=$HOME/nodebuild/static/out/Release/$name.wasm
if [ "$name" != node ] && [ "$MODE" != static ] && [ "$MODE" != icu ] && [ -e "$tool" ]; then
  # The programs that the build runs write the same files as in the static build.
  cp "$tool" "$out"
else
  "$driver" -O2 $pic -static $limit $stack "$here/main-tls.cc" "${args[@]}"
fi
case $name in
torque | mksnapshot | bytecode_builtins_list_generator | gen-regexp-special-case | node_js2c | \
  icupkg | genccode | genrb | iculslocs)
  mv "$out" "$out.wasm"
  cat >"$out" <<END
#!/bin/sh
exec $HOME/nodebuild/nodejs/bin/node $here/guest.mjs --cpus 4 --share $NODE_TREE -- $(readlink -f "$out.wasm") "\$@"
END
  chmod +x "$out"
  ;;
esac
