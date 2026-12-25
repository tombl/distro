#!/usr/bin/env bash
# size.sh kernel... : raw, gzip -9, brotli -11 of /tmp/k/<kernel>/vmlinux.wasm
B=$(ls /tmp/b/brotli*/bin/brotli | head -1)
for k in "$@"; do f=/tmp/k/$k/vmlinux.wasm; [ -e $f ] && printf '%-28s %9d %9d %9d\n' $k $(stat -Lc %s $f) $(gzip -9c $f | wc -c) $($B -q 11 --lgwin=24 -c $f | wc -c); done
