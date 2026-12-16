#!/bin/busybox sh

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  echo "::vm-test::fail"
  while :; do :; done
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

echo "::vm-test::pass"
