#!/bin/busybox sh

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin

cd /tmp || fail "cd /tmp"

cat >hello.c <<'SRC'
#include <stdio.h>
int main(void) {
  puts("hello from guest clang");
  return 0;
}
SRC
clang -O2 hello.c -o hello-c || fail "compiling C"
[ "$(./hello-c)" = "hello from guest clang" ] || fail "running C"

cat >hello.cc <<'SRC'
#include <iostream>
#include <stdexcept>
#include <vector>
int main() {
  try {
    std::vector<int>{}.at(1);
  } catch (const std::out_of_range &) {
    std::cout << "hello from guest clang++\n";
  }
}
SRC
clang++ -O2 hello.cc -o hello-cxx || fail "compiling C++"
[ "$(./hello-cxx)" = "hello from guest clang++" ] || fail "running C++"

# Separate compilation through an archive.
printf 'int answer(void) { return 42; }\n' >answer.c
printf 'int answer(void);\nint main(void) { return answer() == 42 ? 0 : 1; }\n' >main.c
clang -c answer.c -o answer.o || fail "compiling answer"
llvm-ar rcs libanswer.a answer.o || fail "archiving"
clang main.c -L. -lanswer -o answer || fail "linking archive"
./answer || fail "running archive program"

# The platform's memory limit is only a default: the caller's own flag wins
# whether or not the link also compiles. The limit is the second LEB128 number
# after the shared memory import's name and flags, in 64 KiB pages.
expect_max_memory() {
  head -c 4096 "$1" | od -An -v -tx1 | tr -d ' \n' |
    grep -qE "066d656d6f72790203([89a-f][0-9a-f])*[0-7][0-9a-f]$2" ||
    fail "$1: memory limit is not $2"
}
default=8020 # 4096 pages, 256 MiB
gib=808001   # 16384 pages, 1 GiB
max=--max-memory=1073741824
clang -c hello.c -o hello.o || fail "compiling hello.o"
for input in hello.c hello.o; do
  clang $input -o max-default || fail "linking $input with the default limit"
  expect_max_memory max-default $default
  clang $input -Wl,$max -o max-wl || fail "linking $input with -Wl,$max"
  expect_max_memory max-wl $gib
  clang -Xlinker $max $input -o max-xlinker || fail "linking $input with -Xlinker $max"
  expect_max_memory max-xlinker $gib
done
