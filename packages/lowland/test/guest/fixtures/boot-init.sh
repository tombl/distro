#!/bin/busybox sh
# The initramfs of a guest without an agent: hands over to /init on the first disk.

export PATH=/bin:/sbin

mount -t devtmpfs devtmpfs /dev || exit 1
until [ -b /dev/vda ]; do sleep 0.1; done
mount -t erofs -o ro /dev/vda /mnt || exit 1
# The disk's /init mounts its own.
umount /dev
exec switch_root /mnt /init
