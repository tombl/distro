#!/bin/busybox sh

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

[ "$(zig version)" = 0.17.1 ] || fail "wrong version"

# Threads, files, a child process and a TCP server, compiled here.
zig build-exe /usr/src/full.zig --name full -OReleaseSafe || fail "build-exe exited with $?"
actual=$(./full) || fail "full exited with $?"
[ "$actual" = 'threads 4000
file contents
child argument
exit 7
tcp 8 clients' ] || fail "full printed: $actual"

# A C object, linked in and run at once, and a source file's own tests.
echo 'int add(int a, int b) { return a + b; }' >add.c
cc -c add.c -o add.o
cat >mixed.zig <<'EOF'
const std = @import("std");
extern fn add(a: c_int, b: c_int) c_int;

pub fn main() !void {
    if (add(40, 2) != 42) return error.WrongSum;
}

test add {
    try std.testing.expectEqual(42, add(40, 2));
}
EOF
zig run mixed.zig add.o -lc || fail "zig run exited with $?"
zig test mixed.zig add.o -lc || fail "zig test exited with $?"

# C sources need Clang inside Zig. They must be refused, not left out.
if zig build-exe mixed.zig add.c -lc 2>errors; then fail "a C source file was accepted"; fi
grep -q 'does not support compiling C objects' errors || fail "wrong C source error: $(cat errors)"
if zig cc -c add.c -o add2.o 2>errors; then fail "zig cc was accepted"; fi
grep -q 'does not support compiling C objects' errors || fail "wrong zig cc error: $(cat errors)"

# A function that no library has must fail here, not when the program starts.
if zig build-exe mixed.zig -lc 2>errors; then fail "a missing function was accepted"; fi
grep -q 'undefined symbol: add' errors || fail "wrong missing function error: $(cat errors)"

# A library found with -l, whose functions name it as theirs.
echo 'int seven(void) { return 7; }' >seven.c
cc -c seven.c -o seven.o || fail "cc seven.c exited with $?"
ar rcs libseven.a seven.o || fail "ar exited with $?"
cat >system.zig <<'EOF'
extern "seven" fn seven() c_int;

pub fn main() !void {
    if (seven() != 7) return error.WrongNumber;
}
EOF
zig run system.zig -L. -lseven -lc || fail "zig run with -lseven exited with $?"

# A static library, for a C program.
echo 'export fn twice(n: c_int) c_int { return n * 2; }' >twice.zig
echo 'int twice(int); int main(void) { return twice(21) != 42; }' >use.c
zig build-lib twice.zig -OReleaseSmall || fail "build-lib exited with $?"
cc use.c libtwice.a -o use || fail "linking the library exited with $?"
./use || fail "the library's caller exited with $?"

# A build.zig with a library module, a program and tests.
cp -r /usr/src/project project
cd project || fail "no project"
zig build test --summary all || fail "zig build test exited with $?"
zig build || fail "zig build exited with $?"
actual=$(zig-out/bin/project 20 22) || fail "project exited with $?"
[ "$actual" = 42 ] || fail "project printed: $actual"

# Errors must be errors: a compile error and a failing test.
sed -i 's/a + b/a - b/' src/root.zig
if zig build test 2>errors; then fail "a failing test passed"; fi
grep -q 'expected 42, found -2' errors || fail "wrong test failure: $(cat errors)"
