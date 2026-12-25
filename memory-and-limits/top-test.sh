#!/bin/busybox sh
export PATH=/bin:/sbin:/usr/bin:/usr/sbin
mount -t proc proc /proc; mount -t devtmpfs devtmpfs /dev
taskset -p 1 $$ >/dev/null
up() { cut -d' ' -f1 /proc/uptime; }
taskset 2 awk 'BEGIN { for (i = 0; i < 40000000; i++) x += i; print "awk done" }' &
p=$!; sleep 1
s() { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ u k _ < /proc/$p/stat && echo "stat: uptime $(up) awk utime $u stime $k rss $(sed -n 's/VmRSS:[ 	]*//p' /proc/$p/status)"; }
s; a=$(up); top -b -n 4 -d 2 | grep -E ' awk B|\[awk|^CPU'; echo "top took $a to $(up)"; s
kill -0 $p && echo "awk is still computing"
wait $p; echo "awk ended at $(up)"; times
