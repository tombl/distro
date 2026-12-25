#!/bin/bash
# split.sh <out> <debug.config or ""> <scripts/config args...>: defconfig, features through scripts/config, olddefconfig, build (tree linux-udmabuf)
o=$1 d=$2; shift 2; cd /home/user/workspace/repo; export SRC=linux-udmabuf; O=/home/user/workspace/$o; K=.amp/in/orb-backup/kbuild-src.sh
$K $o defconfig $d > /tmp/$o.log 2>&1 || exit 1
[ $# -gt 0 ] && { bash ../linux-udmabuf/scripts/config --file $O/.config "$@"; $K $o olddefconfig >> /tmp/$o.log 2>&1 || exit 1; }
[ -n "$CONFIG_ONLY" ] || { $K $o vmlinux.wasm >> /tmp/$o.log 2>&1; echo "$o build $? $(stat -c %s $O/vmlinux.wasm) $(gzip -c $O/vmlinux.wasm | wc -c)"; }
grep -E '^CONFIG_(DRM|DRM_VIRTIO_GPU|FB|FRAMEBUFFER_CONSOLE|UDMABUF|INPUT_EVDEV|VIRTIO_INPUT|VIRTIO_MENU|MEMFD_CREATE|DEBUG_INFO|DRM_FBDEV_EMULATION)=' $O/.config | tr '\n' ' '; echo
