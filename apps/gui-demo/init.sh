#!/bin/sh
export PATH=/bin HOME=/root
mount -t devtmpfs dev /dev
mount -t proc proc /proc
mount -t sysfs sys /sys
mkdir -p /dev/pts /dev/shm /root /run /tmp
mount -t devpts devpts /dev/pts
mount -t tmpfs tmp /run

export XDG_RUNTIME_DIR=/run LIBSEAT_BACKEND=noop WLR_RENDERER=pixman
cd || exit
exec sh
