#!/bin/busybox sh

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  echo "::vm-test::fail"
  while :; do :; done
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin

expect() {
  expected=$1
  shift
  actual=$("$@") || fail "$* exited with $?"
  [ "$actual" = "$expected" ] || fail "$*: expected '$expected', got '$actual'"
}

for program in hello-c hello-c-rust-target hello-c-thinlto hello-cmake hello-meson; do
  expect "hello from C" "$program"
done
for program in hello-cxx hello-cxx-lto hello-cmake-cxx hello-meson-cxx; do
  expect "hello from C++" "$program"
done
expect "hello Linux" env SDK_GREETING=hello hello-args Linux
expect "Hello, world!" hello
expect "hi" hello --greeting=hi
expect "hello from Rust" hello-rust
expect "C and Rust agree on stat" rust-cc
expect "ABI checked" check-ports
expect "ABI checked" installed-ports
expect "" install-test
expect "hello from Go" hello-go
expect "hello from C via Go" hello-cgo
expect "Go module ports checked" check-modules

echo "::vm-test::pass"
while :; do :; done
