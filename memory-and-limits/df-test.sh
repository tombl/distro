#!/bin/busybox sh
export PATH=/bin:/sbin:/usr/bin:/usr/sbin
mkdir -p /proc /rw
mount -t proc proc /proc; mount -t tmpfs -o size=1g tmpfs /rw
mkdir -p /rw/up /rw/work /rw/root
mount -t overlay -o lowerdir=/,upperdir=/rw/up,workdir=/rw/work overlay /rw/root || echo "overlay failed"
mount -t proc proc /rw/root/proc; mkdir -p /rw/root/tmp; mount -t tmpfs -o mode=1777,size=1g tmpfs /rw/root/tmp
cat > /rw/root/t.sh <<'X'
echo "--- df"; df; echo "exit $?"
echo "--- df /tmp /"; df /tmp /; echo "exit $?"
echo "--- df --total"; df --total | tail -1
grep -E ' /tmp | / ' /proc/self/mountinfo
head -c 104857600 /dev/zero >/dev/null 2>&1
busybox awk 'BEGIN { for (i = 0; i < 160; i++) print i }' >/dev/null
fill() { i=0; while [ $i -lt 100 ]; do busybox dd if=/m of=$1.$i bs=1048576 count=1 2>/dev/null; i=$((i+1)); done; }
busybox truncate -s 1048576 /m
fill /tmp/f; echo "--- 100 MiB in /tmp"; df /tmp
fill /f; echo "--- 100 MiB in /"; df /
echo "mount point inode: ls -i / says $(ls -i / | busybox awk '$2=="tmp"{print $1}'), ls -di /tmp says $(ls -di /tmp | busybox awk '{print $1}'), stat says $(stat -c %i /tmp)"
X
busybox chroot /rw/root /bin/busybox sh /t.sh
