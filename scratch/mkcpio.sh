#!/bin/sh
# mkcpio.sh out.cpio: busybox, the guest tests and init
set -e
D=/home/user/workspace/repo/.amp/in/orb-backup/guest; W=$(mktemp -d); BB=$(ls -d /nix/store/*-busybox-static-wasm32-unknown-linux-musl-1.37.0 | grep -v inputDer | head -1)
mkdir -p $W/bin $W/dev $W/proc $W/sys; cp -r $BB/bin/. $W/bin/; chmod -R u+w $W
cp $D/init $W/init; chmod +x $W/init; cp $D/bin/* $W/bin/ 2>/dev/null || true; [ -f $D/start ] && cp $D/start $W/start && chmod +x $W/start
for d in $EXTRA; do cp -r $d/. $W/; chmod -R u+w $W; done
(cd $W && find . | nix shell nixpkgs#cpio -c cpio -o -H newc --quiet) > $1; rm -rf $W; ls -la $1
