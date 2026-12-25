#!/usr/bin/env bash
# mk.sh ARM bash|git : initramfs with that arm's binary; everything else identical
set -e; W=/var/tmp/2026-12-22-fork; B=$W/bench; S=$(mktemp -d $B/st.XXXX); trap 'chmod -R u+w $S; rm -rf $S' EXIT
mkdir -p $S/{bin,dev,proc,tmp,usr/bin,b,usr/include/sys}; BB=/nix/store/p2mdarsz18kps7vy1h0n870ii5vcby5z-busybox-static-wasm32-unknown-linux-musl-1.37.0/bin/busybox
cp $BB $S/bin/busybox; cp $B/fix/w.sh $S/b/; ln -s /bin/busybox $S/b/true
if [ $2 = git ]; then G=/nix/store/nb5p6qk1qidm69d4557p67qajr4jyk16-git-static-wasm32-unknown-linux-musl-2.55.0; [ $1 = base ] || G=/nix/store/wfgs8zjmpyzk64ljyhg45k18w4xf0mpx-git-static-wasm32-unknown-linux-musl-2.55.0
  cp -rP $G/usr $S/; chmod -R u+w $S; rm -rf $S/usr/share; cp $W/bin/git.$1 $S/usr/bin/git; cp $W/bin/bash.base $S/bin/bash; cp -r $B/fix/repo $S/b/repo
else cp $W/bin/bash.$1 $S/bin/bash; cp $B/fix/repo/src/stdio/vfprintf.c $S/b/text.c; cp /var/tmp/lowland-compile-suite/zlib.tar.gz $S/b/
  cp -rP /nix/store/4k97nxv9l70izvnrmsz12s8d5ri86xkb-clang-static-wasm32-unknown-linux-musl-22.1.8/. $S/; chmod -R u+w $S; cp /var/tmp/lowland-compile-suite/headers/sys/mman.h $S/usr/include/sys/mman.h; fi
chmod -R u+w $S; chmod 755 $S/bin/*; cat > $S/init <<'X'
#!/bin/busybox sh
/bin/busybox mount -t devtmpfs dev /dev; /bin/busybox mount -t proc proc /proc; /bin/busybox --install -s /bin 2>/dev/null
export PATH=/bin:/usr/bin LC_ALL=C W ITERS; /bin/bash /b/w.sh; echo "@DONE"; while :; do /bin/busybox sleep 1000; done
X
chmod 755 $S/init; (cd $S; find . -mindepth 1 | LC_ALL=C sort | cpio --quiet --owner=0:0 -oH newc) > $B/cpio/$2.$1.cpio; ls -la $B/cpio/$2.$1.cpio | awk '{print $5,$9}'
