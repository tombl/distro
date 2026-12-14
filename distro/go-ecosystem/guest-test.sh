#!/bin/busybox sh

fail() {
  printf 'go ecosystem guest failure: %s\n' "$*"
  echo "::vm-test::fail"
  while :; do :; done
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin
export HOME=/tmp/home
export TMPDIR=/tmp

mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs failed"
mount -t proc proc /proc || fail "mounting proc failed"
/vm-test-setup-dev-fd || fail "creating /dev/fd links failed"
mkdir -p "$HOME" || fail "creating HOME failed"

mkdir -p /dev/pts
mount -t devpts devpts /dev/pts || fail "mounting devpts"
ip link set lo up || fail "bringing up loopback"
mkdir -p /etc
echo '127.0.0.1 localhost' >/etc/hosts || fail "setting up localhost"
for test_binary in /bin/*.test; do
  printf 'running %s\n' "$test_binary"
  suite=$(basename "$test_binary" .test)
  mkdir -p "/tmp/$suite" || fail "creating $suite directory"
  cd "/tmp/$suite" || fail "preparing $suite"
  if [ -d "/fixtures/$suite" ]; then
    cp -r "/fixtures/$suite/." . || fail "copying $suite fixtures"
    chmod -R u+w . || fail "preparing writable fixtures"
  fi
  set -- -test.timeout=120s
  case "$suite" in
  src)
    # fzf assumes an unprivileged user and Setpgid support. The randomized
    # ANSI tests can exhaust the Go stack on SMP.
    set -- "$@" -test.skip='^(TestHistory|TestReadFromCommand|TestNextAnsiEscapeSequence_Fuzz_)'
    ;;
  go-sqlite3)
    # WAL needs shared mappings and is disabled in the module port.
    set -- "$@" -test.short -test.skip='^TestSetFileControlInt$/^PERSIST_WAL$'
    ;;
  ssh)
    set -- "$@" -test.short
    ;;
  unix)
    # Exercise the supported file, descriptor, identity, path, vectored-I/O,
    # message, epoll, and timer ABI. TestWasmABI* (go-compat's
    # x-sys-abi-wasm_test.go) checks the values crossing the wasm32 kernel
    # boundary. mmap remains deliberately unsupported.
    set -- "$@" -test.v -test.run='^Test(Env|Uname|StatFieldNames|Devices|Auxv|ErrnoSignalName|SignalNum|FcntlInt|FcntlFlock|Rlimit|SeekFailure|Dup|Getwd|Fstatat|Fchmodat|Mkdev|Pipe|Renameat|Faccessat|Openat2|WritevReadv|PwritevPreadv|PwritevOffset|PwritevOffsets|ReadvAllocate|ClockNanosleep|Epoll|Timerfd|SendmsgBuffers|WasmABI.*)$'
    ;;
  yqlib)
    cd pkg/yqlib || fail 'missing yq fixtures'
    set -- "$@" -test.skip='^TestChangeOwner'
    ;;
  esac
  "$test_binary" "$@" || fail "$suite exited with $?"
done
cd /tmp || fail "entering /tmp"

printf 'smoking static cgo ABI\n'
cgo-prototype >/tmp/static-cgo.out 2>&1 ||
  fail "static cgo prototype failed: $(cat /tmp/static-cgo.out)"
grep -q 'C-created pthread callbacks passed' /tmp/static-cgo.out ||
  fail "static cgo prototype did not finish: $(cat /tmp/static-cgo.out)"

printf 'smoking cgo with a C library dependency\n'
cgo-zlib >/tmp/cgo-zlib.out 2>&1 || fail "cgo zlib failed: $(cat /tmp/cgo-zlib.out)"
grep -q '^zlib .* roundtrip: 1024 -> ' /tmp/cgo-zlib.out ||
  fail "cgo zlib returned unexpected output: $(cat /tmp/cgo-zlib.out)"

echo "::vm-test::pass"
while :; do :; done
