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

# A C source beside Zig, run at once, tested, and in a library with it.
cat >add.c <<'EOF'
#include <setjmp.h>

static jmp_buf done;

int add(int a, int b)
{
	int code = setjmp(done);
	if (!code)
		longjmp(done, a + b);
	return code;
}
EOF
cat >mixed.zig <<'EOF'
const std = @import("std");
extern fn add(a: c_int, b: c_int) c_int;

export fn twice(a: c_int) c_int {
    return add(a, a);
}

pub fn main() !void {
    if (twice(21) != 42) return error.WrongSum;
}

test twice {
    try std.testing.expectEqual(42, twice(21));
}
EOF
zig run mixed.zig add.c -lc || fail "zig run exited with $?"
zig test mixed.zig add.c -lc || fail "zig test exited with $?"
sed '/^pub fn main/,/^}/d' mixed.zig >library.zig
zig build-lib library.zig add.c -lc || fail "zig build-lib exited with $?"

# A program without any Zig, linked with that library.
cat >main.c <<'EOF'
#include <stdio.h>
#include <stdlib.h>

int twice(int a);

int main(int argc, char **argv)
{
	int a = atoi(argv[1]);
	printf("%d %d\n", twice(21), a * 2);
	return 0;
}
EOF
zig cc -Wall main.c liblibrary.a -o main || fail "zig cc exited with $?"
actual=$(./main 4) || fail "main exited with $?"
[ "$actual" = '42 8' ] || fail "main printed: $actual"
# In Debug mode, Zig makes C report undefined behavior.
if ./main 2000000000 2>errors; then fail "an overflow passed"; fi
grep -q 'signed integer overflow' errors || fail "wrong overflow report: $(cat errors)"

# A library found with -l, whose functions name it as theirs.
echo 'int seven(void) { return 7; }' >seven.c
zig cc -c seven.c -o seven.o || fail "zig cc -c exited with $?"
ar rcs libseven.a seven.o || fail "ar exited with $?"
cat >system.zig <<'EOF'
extern "seven" fn seven() c_int;

pub fn main() !void {
    if (seven() != 7) return error.WrongNumber;
}
EOF
zig run system.zig -L. -lseven -lc || fail "zig run with -lseven exited with $?"

# A build.zig with a Zig module, C, C++, a translated C header and tests.
cp -r /usr/src/project project
cd project || fail "no project"
zig build test --summary all || fail "zig build test exited with $?"
zig build --summary all || fail "zig build exited with $?"
actual=$(zig-out/bin/project 20 22) || fail "project exited with $?"
[ "$actual" = 'sum 42' ] || fail "project printed: $actual"
# This one throws and catches a C++ exception.
actual=$(zig-out/bin/project 2147483647 1) || fail "project exited with $?"
[ "$actual" = 'sum -1' ] || fail "project printed: $actual"

# A changed header rebuilds what includes it.
sed -i 's/"sum"/"total"/' src/greeting.h
zig build || fail "zig build exited with $?"
actual=$(zig-out/bin/project 20 22) || fail "project exited with $?"
[ "$actual" = 'total 42' ] || fail "the changed project printed: $actual"

# Errors must be errors: in C, and a failing test.
sed -i 's/greeting->value/greeting->valeu/' src/greeting.c
if zig build 2>errors; then fail "a C error was accepted"; fi
grep -q "greeting.c:5:.*no member named 'valeu'" errors || fail "wrong C error: $(cat errors)"
sed -i 's/a + b/a - b/' src/root.zig
if zig build test 2>errors; then fail "a failing test passed"; fi
grep -q 'expected 42, found -2' errors || fail "wrong test failure: $(cat errors)"
