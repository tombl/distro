#!/bin/busybox sh
set -eu

fail() {
  echo "install-lowland: $*" >&2
  exit 1
}

# Only the live image gets a spare disk. Its boot share is exported from
# this browser and must be mounted before any writes reach the disk.
if [ -e /etc/lowland-installed ] ||
  [ ! -b /dev/vdb ] || ! grep -q ' /boot virtiofs ' /proc/mounts; then
  fail "no installation disk available"
fi

# The lock is per boot. The marker on the boot share survives a reload
# or a failed apk.
lock=/run/lowland-install
pending=/boot/.installing
mkdir "$lock" 2>/dev/null || fail "an installation is already running"
target=
cleanup() {
  if [ -n "$target" ]; then
    umount "$target/boot" 2>/dev/null || true
    umount "$target" 2>/dev/null || true
    rmdir "$target" 2>/dev/null || true
  fi
  rmdir "$lock"
}
trap cleanup EXIT
if [ -d "$pending" ]; then
  [ "$#" -eq 1 ] && [ "$1" = --retry ] || fail "unfinished installation, use install-lowland --retry"
else
  [ ! -e /boot/index.html ] || fail "Lowland is already installed"
  [ "$#" -eq 0 ] || fail "usage: install-lowland"
  # The browser checked the disk before attaching it. Flush any writes
  # made in this shell before checking the kernel's completed write count.
  sync
  block=/sys/class/block/vdb
  [ "$(cat "$block/queue/iostats")" = 1 ] || fail "cannot verify the installation disk"
  read -r _ _ _ _ writes _ <"$block/stat" || fail "cannot verify the installation disk"
  [ "$writes" = 0 ] || fail "disk written during this session, refusing to format /dev/vdb"
  mkdir "$pending"
fi

target=$(mktemp -d /tmp/lowland.XXXXXX)
printf 'Creating an ext4 filesystem on /dev/vdb (%s MiB).\n' "$(($(cat /sys/class/block/vdb/size) / 2048))"
mke2fs -q -t ext4 -F -L LOWLAND_ROOT -m 0 /dev/vdb
mount -t ext4 /dev/vdb "$target"
mkdir -p \
  "$target/boot" \
  "$target/dev" \
  "$target/etc/apk/keys" \
  "$target/mnt" \
  "$target/proc" \
  "$target/run" \
  "$target/sys" \
  "$target/tmp"
chmod 1777 "$target/tmp"
mount --bind /boot "$target/boot"
cp /etc/apk/keys/site.rsa.pub "$target/etc/apk/keys/site.rsa.pub"
cp /etc/apk/repositories "$target/etc/apk/repositories"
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
cp -P /etc/resolv.conf "$target/etc/resolv.conf"
touch "$target/etc/lowland-installed"
test -s "$target/boot/index.html"
sync
umount "$target/boot"
umount "$target"
rmdir "$target"
target=
rmdir "$pending"

printf '\nInstallation complete. Run reboot to start from disk.\n'
