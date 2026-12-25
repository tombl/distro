#!/bin/sh
# Builds the kernel worktrees linux-base and linux-memfd, one after the other
for t in linux-base linux-memfd; do for m in defconfig vmlinux.wasm; do SRC=$t /home/user/workspace/repo/.amp/in/orb-backup/kbuild-src.sh $t-out $m || exit 1; done; done
echo KPAIR DONE
