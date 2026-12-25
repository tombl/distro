#!/usr/bin/env bash
# run.sh NAME WASM CPUS : boot one guest program as /guest
set -e; W=/var/tmp/2026-12-22-fork; S=$(mktemp -d $W/tmp.XXXX); trap 'rm -rf $S' EXIT; mkdir -p $S/{bin,dev,proc,tmp}
cp /nix/store/p2mdarsz18kps7vy1h0n870ii5vcby5z-busybox-static-wasm32-unknown-linux-musl-1.37.0/bin/busybox $S/bin/busybox; chmod u+w $S/bin/busybox
ln -s busybox $S/bin/sh; ln -s busybox $S/bin/echo; cp $2 $S/guest; chmod 755 $S/guest
printf '#!/bin/busybox sh\nexport PATH=/bin; busybox mount -t devtmpfs d /dev; busybox mount -t proc p /proc\n/guest\necho GUEST-EXIT=$?\nwhile :; do busybox sleep 100; done\n' > $S/init; chmod +x $S/init
(cd $S; find . -mindepth 1 | cpio --quiet -oH newc > ../$(basename $S).cpio); C=$W/$(basename $S).cpio
[ -z "$KEEP" ] || { mv $C $W/bench/cpio/$1.cpio; exit; }
timeout 80 node $W/boot.mjs $C $3 'GUEST-EXIT=0' > $W/logs/$1.log 2>&1 && echo "PASS $1" || { echo "FAIL $1"; grep -v "sleep: not" $W/logs/$1.log | tail -c 1500; }; rm -f $C
