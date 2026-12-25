B=$(cd "$(dirname "$0")" && pwd); cd /tmp/src/glib-2.90.3
git checkout -q glib/g*.c gobject/g*.c gio/g*.c && cp $B/gwasm.h glib/ && python3 $B/callsites.py && python3 $B/signals.py && python3 $B/spawn.py && python3 $B/mapped.py
export PATH=$HOME/.local/bin:/tmp/sdk/bin:$PATH PKG_CONFIG_LIBDIR=/tmp/sys/lib/pkgconfig
nice ninja -C /tmp/gw -k0 > /tmp/cg.log 2>&1; grep "error:\|undefined symbol\|FAILED\|gwasm" /tmp/cg.log | sort | uniq -c | head -20; tail -n1 /tmp/cg.log
