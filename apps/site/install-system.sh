#!/bin/busybox sh
set -e

target=/mnt

# The page only attaches a disk without a finished installation. Without one,
# /boot can be an installed system's, so stop before writing to it.
if [ ! -b /dev/vdb ]; then
  echo "install-lowland: there is no disk to install to" >&2
  exit 1
fi

# The page offers the disk for another try for as long as this file exists.
: >/boot/installing
mkdir -p "$target"
mke2fs -q -t ext4 -F -m 0 /dev/vdb
mount -t ext4 /dev/vdb "$target"
mkdir -p \
  "$target/boot" \
  "$target/dev" \
  "$target/mnt" \
  "$target/proc" \
  "$target/run" \
  "$target/sys" \
  "$target/tmp"
chmod 1777 "$target/tmp"
mount --bind /boot "$target/boot"

cleanup() {
  umount "$target/boot" 2>/dev/null || true
  umount "$target" 2>/dev/null || true
}
trap cleanup EXIT

# The new system's own settings, so that it can upgrade whatever this installs.
mkdir -p "$target/etc/apk"
cp -r /etc/apk/keys /etc/apk/repositories "$target/etc/apk/"
apk \
  --root "$target" \
  --arch wasm32 \
  add --initdb \
  apk-tools \
  busybox \
  e2fsprogs \
  lowland-boot

cp /sbin/site-init "$target/init"
cp /etc/os-release "$target/etc/os-release"
cp /etc/resolv.conf "$target/etc/resolv.conf"
touch "$target/etc/lowland-installed"
sync
cleanup
trap - EXIT
rm /boot/installing

printf '\nInstallation complete. Reload the page to boot the installed system.\n'
