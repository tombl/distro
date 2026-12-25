#!/bin/busybox sh
# Tries zig init, a system library, -femit-docs and the ziglua project. Needs sources.tar; see the readme.

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin HOME=/tmp/home
mkdir -p /tmp
for fs in dev:devtmpfs proc:proc; do
  mountpoint -q "/${fs%:*}" || mount -t "${fs#*:}" none "/${fs%:*}" || fail "mounting /${fs%:*} failed"
done
mount -t tmpfs tmpfs /tmp || fail "mounting /tmp failed"
mkdir -p "$HOME"
ip link set lo up || fail "could not start loopback"
cd /tmp || fail "no /tmp"
export TERM=dumb
tar xf /usr/src/zig.tar -C / || fail zig
rm /usr/src/zig.tar; tar xf /usr/src/sources.tar -C /tmp || fail sources
echo "== init"; mkdir /tmp/hello; cd /tmp/hello; zig init 2>&1 | tail -3; zig build run 2>&1 | tail -5; zig build test --summary all 2>&1 | tail -8
echo "== system library"; cd /tmp; echo 'int seven(void){return 7;}' >s.c; cc -c s.c; ar rcs /usr/lib/libseven.a s.o
cat >u.zig <<'E'
extern "seven" fn seven() c_int;
extern fn cosf(x: f32) f32;
pub fn main() !void { if (seven() != 7 or cosf(0) != 1) return error.Bad; }
E
zig run u.zig -lseven -lc; echo "system lib rc $?"
echo "== docs"; cp s.c d.c; echo '/// Doc.
pub fn f() void {}' >d.zig; zig build-lib d.zig -femit-docs -fno-emit-bin; echo "docs rc $?"; ls -la docs
echo "== zlua"; cd /tmp/ziglua; time zig build test -Dlang=lua54 --system /tmp/packages --summary all 2>&1 | grep -v generate-def | tail -50
