px() { printf "$1" | dd of=/dev/fb0 bs=4 seek=$2 conv=notrunc 2>/dev/null; echo "write $?"; sleep 1; }
s() { echo "$1: crtc $(cat /sys/class/drm/card0-*/enabled) dpms $(cat /sys/class/drm/card0-*/dpms)"; }
s boot; px '\020\200\377\000' 3; s "after a plain write"
[ "$1" = blank ] && { echo 0 > /sys/class/graphics/fb0/blank; echo "unblank $?"; }
[ "$1" = mode ] && { cat /sys/class/graphics/fb0/modes; head -n1 /sys/class/graphics/fb0/modes > /sys/class/graphics/fb0/mode; echo "mode $?"; }
sleep 1; s "after $1"; px '\020\200\377\000' 5; echo FBDD_"END"
