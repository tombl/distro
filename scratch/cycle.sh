#!/bin/sh
# rebuild kernel, JS and guest programs, then repack
cd /home/user/workspace/repo; B=.amp/in/orb-backup
$B/kbuild.sh linux-out vmlinux.wasm > /tmp/kbuild.log 2>&1 || { grep -A5 ' error:\|undefined' /tmp/kbuild.log | head -40; exit 1; }
cp ../linux-out/vmlinux.wasm packages/lowland/vmlinux.wasm
(cd packages/lowland && nix develop ../.. -c pnpm build 2>&1 | grep -E 'error' && exit 1)
$B/build-guest.sh | grep error; $B/mkcpio.sh /tmp/gui.cpio
