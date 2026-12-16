#!/bin/busybox sh
# Guest side of the compiler benchmark. Each step is bracketed by
# ::bench::begin/end markers on the console; the host runner times the span and
# samples its own CPU time and RSS at each marker. The host answers the
# ::bench::steps prompt with the space-separated groups to run.

export PATH=/bin:/sbin:/usr/bin:/usr/sbin
export HOME=/root

fail() {
  echo "::vm-test::fail: $*"
  while :; do :; done
}

mount -t proc proc /proc 2>/dev/null
mount -t devtmpfs devtmpfs /dev 2>/dev/null
mount -t tmpfs tmpfs /tmp 2>/dev/null
[ -x /vm-test-setup-dev-fd ] && /vm-test-setup-dev-fd

echo "::bench::steps"
read -r steps
want() {
  case " $steps " in *" $1 "*) return 0 ;; esac
  return 1
}

step() {
  name=$1
  shift
  echo "::bench::begin $name"
  "$@" >/tmp/step.log 2>&1
  status=$?
  echo "::bench::end $name $status"
  if [ "$status" -ne 0 ]; then
    tail -20 /tmp/step.log
    fail "$name exited $status"
  fi
}

cd /tmp || fail "cd /tmp"
cp /bench/hello.c /bench/sqlite3.i . || fail "copying inputs"
echo "::bench::cpus $(grep -c ^processor /proc/cpuinfo 2>/dev/null)"

if want version; then
  for i in 1 2 3; do step "version-$i" clang --version; done
fi

if want hello; then
  for i in 1 2 3 4 5; do step "hello-c-$i" clang -O2 -c hello.c -o hello.o; done
  for i in 1 2 3; do step "hello-link-$i" clang -O2 hello.c -o hello; done
  ./hello >/dev/null || fail "running hello"
fi

if want exec; then
  # Process creation and exec alone: 100 spawns of a tiny static program.
  printf 'int main(void) { return 0; }\n' >empty.c
  clang -O2 empty.c -o empty || fail "building empty"
  # shellcheck disable=SC2016 # expanded by the inner shell
  step exec-empty-x100 sh -c 'i=0; while [ $i -lt 100 ]; do ./empty; i=$((i + 1)); done'
  # shellcheck disable=SC2016
  step exec-busybox-true-x100 sh -c 'i=0; while [ $i -lt 100 ]; do /bin/true; i=$((i + 1)); done'
fi

if want sqlite-O0; then
  for i in 1 2 3; do
    step "sqlite-O0-$i" clang -O0 -c sqlite3.i -o sqlite3.o -w
  done
fi

if want sqlite-O2; then
  for i in 1 2; do
    step "sqlite-O2-$i" clang -O2 -c sqlite3.i -o sqlite3.o -w
  done
fi

if want sqlite-O0-ftime; then
  step "sqlite-O0-ftime" clang -O0 -c sqlite3.i -o sqlite3.o -w -ftime-report
  cat /tmp/step.log
fi

if want zlib; then
  jobs=$(grep -c ^processor /proc/cpuinfo)
  rm -rf zlib
  mkdir zlib || fail "mkdir zlib"
  tar -xzf /bench/zlib.tar.gz -C zlib --strip-components=1 || fail "unpacking zlib"
  cd zlib || fail "cd zlib"
  step zlib-configure env CC=clang AR=llvm-ar RANLIB=llvm-ranlib CFLAGS=-O2 ./configure --static
  step zlib-make make -j"$jobs" libz.a example minigzip
  ./example >/dev/null || fail "running zlib example"
  step zlib-clean make clean
  step zlib-make-j1 make -j1 libz.a example minigzip
  cd /tmp || fail "cd /tmp"
fi

echo "::vm-test::pass"
