#!/bin/busybox sh
set -eu

fail() {
  echo "install-lowland: $*" >&2
  exit 1
}

disk=/dev/disk/by-id/virtio-install
usage="usage: install-lowland [--size SIZE | --retry | --check]"
if [ "$#" -eq 1 ] && [ "$1" = --help ]; then
  echo "$usage"
  echo "Use whole MiB or GiB, e.g. --size 256M or --size 2G (default 128M, minimum 64M)."
  echo "Use --retry to restart an interrupted install at its allocated size."
  echo "Use --check to print ready, retry, running, installed, booted or unavailable."
  exit 0
fi

# Report what an install would do without taking the lock or touching the
# disk. The graphical installer offers its controls from this answer.
if [ "$#" -eq 1 ] && [ "$1" = --check ]; then
  if grep -q ' / ext4 ' /proc/mounts; then
    echo booted
  elif [ ! -b "$disk" ] || ! grep -q ' /boot virtiofs ' /proc/mounts; then
    echo unavailable
  elif [ -d /run/lowland-install ]; then
    echo running
  elif [ -d /boot/.installing ]; then
    echo retry
  elif [ -e /boot/boot.json ]; then
    echo installed
  else
    echo ready
  fi
  exit 0
fi

# Only the live image gets a spare disk. Its boot share is exported from
# this browser and must be mounted before any writes reach the disk.
if grep -q ' / ext4 ' /proc/mounts ||
  [ ! -b "$disk" ] || ! grep -q ' /boot virtiofs ' /proc/mounts; then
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
size=default
block=/sys/class/block/$(basename "$(readlink "$disk")")
if [ -d "$pending" ]; then
  [ "$#" -eq 1 ] && [ "$1" = --retry ] || fail "unfinished installation, use install-lowland --retry"
else
  [ ! -e /boot/boot.json ] || fail "Lowland is already installed"
  if [ "$#" -eq 2 ] && [ "$1" = --size ]; then
    size=$2
    case "$size" in
    "" | *[!0-9MmGg]*) fail "$usage" ;;
    esac
  elif [ "$#" -ne 0 ]; then
    fail "$usage"
  fi
  # The browser checked the disk before attaching it. Flush any writes
  # made in this shell before checking the kernel's completed write count.
  sync
  [ "$(cat "$block/queue/iostats")" = 1 ] || fail "cannot verify the installation disk"
  read -r _ _ _ _ writes _ <"$block/stat" || fail "cannot verify the installation disk"
  [ "$writes" = 0 ] || fail "disk written during this session, refusing to format it"
fi

echo "Preparing the installation disk."
# The browser handles this request locally. Wait for Linux to process the
# virtio capacity change before letting mke2fs inspect the block device.
mib=$(wget -Y off -qO- --post-data='' --header "X-Lowland-Size: $size" \
  http://disk.lowland.invalid/prepare) || fail "cannot contact the local disk"
case "$mib" in
"") fail "no response from the local disk" ;;
*[!0-9]*) fail "$mib" ;;
esac
tries=100
until [ "$(cat "$block/size")" = "$((mib * 2048))" ]; do
  [ "$tries" -gt 0 ] || fail "disk size did not change"
  tries=$((tries - 1))
  sleep 0.05
done
[ -d "$pending" ] || mkdir "$pending"

target=$(mktemp -d /tmp/lowland.XXXXXX)
printf 'Creating an ext4 filesystem (%s MiB).\n' "$mib"
mke2fs -q -t ext4 -F -L LOWLAND_ROOT -m 0 "$disk"
mount -t ext4 "$disk" "$target"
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
echo "Installing packages."
apk \
  --root "$target" \
  --arch wasm32 \
  add --initdb \
  apk-tools \
  busybox \
  e2fsprogs \
  lowland-boot \
  lowland-workspace

echo "Finishing the installation."
cp /sbin/site-init "$target/init"
cp /etc/os-release "$target/etc/os-release"
cp -P /etc/resolv.conf "$target/etc/resolv.conf"
test -s "$target/boot/boot.json"
test -s "$target/boot/index.html"
sync
umount "$target/boot"
umount "$target"
rmdir "$target"
target=
rmdir "$pending"

printf '\nInstallation complete. Run reboot to start from disk.\n'
