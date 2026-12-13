#!/bin/busybox sh

fail() {
  printf 'go ecosystem guest failure: %s\n' "$*"
  echo "::vm-test::fail"
  while :; do :; done
}

export PATH=/bin
export HOME=/tmp/home
export TMPDIR=/tmp

mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs failed"
mount -t proc proc /proc || fail "mounting proc failed"
/vm-test-setup-dev-fd || fail "creating /dev/fd links failed"
mkdir -p "$HOME" || fail "creating HOME failed"

for test_binary in /bin/*.test; do
  printf 'running %s\n' "$test_binary"
  test_skip='$^'
  test_verbose=
  case "$test_binary" in
  */age-age.test)
    # The examples open source-tree-relative fixtures which are intentionally
    # not part of this binary-only rootfs. Run every ordinary test instead.
    test_run='^Test'
    ;;
  */caddy-caddy.test)
    # Skip tests which need an IPv6 localhost resolver or source-tree-relative
    # fixtures. The Caddy package check serves a file over loopback.
    test_run='^(TestUnsyncedConfigAccess|TestLoadConcurrent|TestAdminHandler.*|TestNewAdminHandlerRouterRegistration|TestAdminRouterProvisioning|TestAllowedOriginsUnixSocket|TestRemoteAdminAccessControlPathSegmentMatching|TestUnsyncedConfigAccessCanonicalArrayIndices|TestReplacer|TestReplacerSet|TestReplacerReplaceKnown|TestReplacerDelete|TestReplacerMap|TestReplacerNewWithoutFile)$'
    ;;
  */caddy-caddyconfig-caddyfile.test)
    test_run='^(TestFormatter|TestLexer|TestParseVariadic|TestAllTokens|TestEnvironmentReplacement|TestRejectsGlobalMatcher|TestRejectAnonymousImportBlock|TestAcceptSiteImportWithBraces|TestDispenser_.*)$'
    ;;
  */fzf-src.test)
    test_run='.'
    # TestHistory assumes an unprivileged user, subprocess output is not
    # available yet, and the randomized ANSI stress tests currently overflow
    # Go's wasm split stack on SMP guests.
    test_skip='^(TestHistory|TestReadFromCommand|TestNextAnsiEscapeSequence_Fuzz_)'
    ;;
  */go-sqlite3-go-sqlite3.test)
    # Embedded SQLite is the real-world static-cgo stress test. WAL is omitted
    # because the platform intentionally has no mmap; ordinary files,
    # transactions, callbacks, aggregates, and backup remain supported.
    test_run='^Test(Open|OpenNoCreate|Readonly|ForeignKeys|DeferredForeignKey|RecursiveTriggers|Close|Insert|Upsert|Update|Delete|Boolean|Timestamp|Float32|Null|Transaction|TimezoneConversion|Execer|Queryer|Stress|Version|StringContainingZero|BindErrorPaths|FunctionRegistration|AggregatorRegistration|CollationRegistration|DeclTypes|Pinger|UpdateAndTransactionHooks|Authorizer|SetFileControlInt|NonColumnString|NilAndEmptyBytes|InsertNilByteSlice|NamedParam|QueryCommentOnly|Backup)'
    test_skip='^TestSetFileControlInt/PERSIST_WAL$'
    test_verbose=-test.v
    ;;
  */x-crypto-ssh.test)
    test_run='Test(Buffer|ParseCert|ValidateCert|CheckCert|CertSign|MinPayload|WriteExtended|DefaultCiphers|PacketCiphers|CBCOracle|CVE|CompatibleAlgo|PickSignature|VerifyHostKeySignature|FindAgreedAlgorithms|KeyFormatAlgorithms|HandshakeErrorHandling|HandshakePendingPackets|PickIncompatible|ParseGSSAPI|BuildMIC|AutoPortListenBroken|ClientImplements|ClientDialContext|ReadVersion|ExchangeVersions|TransportMax)'
    ;;
  */x-net-proxy.test)
    test_run='Test(PerHost|FromEnvironment)'
    ;;
  */x-net-websocket.test)
    # httptest prefers IPv6 loopback, which this kernel does not enable. Keep
    # the framing and handshake coverage; Caddy's package check covers HTTP.
    test_run='^(TestSecWebSocketAccept|TestHybi.*|TestParseAuthority)$'
    ;;
  */x-sys-unix.test)
    # Exercise the supported file, descriptor, identity, path, vectored-I/O,
    # message, epoll, and timer ABI. TestWasmABI* (go-compat's
    # x-sys-abi-wasm_test.go) checks the values crossing the wasm32 kernel
    # boundary. mmap remains deliberately unsupported.
    test_run='^Test(Env|Uname|StatFieldNames|Devices|Auxv|ErrnoSignalName|SignalNum|FcntlInt|FcntlFlock|Rlimit|SeekFailure|Dup|Getwd|Fstatat|Fchmodat|Mkdev|Pipe|Renameat|Faccessat|Openat2|WritevReadv|PwritevPreadv|PwritevOffset|PwritevOffsets|ReadvAllocate|ClockNanosleep|Epoll|Timerfd|SendmsgBuffers|WasmABI.*)$'
    test_verbose=-test.v
    ;;
  */x-term-x-term.test)
    # devpts is not mounted in this minimal initramfs.
    test_run='^TestIsTerminalTempFile$'
    ;;
  */yq-pkg-yqlib.test)
    test_run='.'
    # Scenario tests are generated from the documentation tree, which is not
    # present in this binary-only rootfs. Keep the parser, node, and encoders.
    test_skip='(Scenarios$|^TestRecipes$|^TestChangeOwner)'
    ;;
  *) test_run='.' ;;
  esac
  "$test_binary" $test_verbose -test.run="$test_run" -test.skip="$test_skip" -test.timeout=120s ||
    fail "$test_binary exited with $?"
done

printf 'smoking static cgo ABI\n'
static-cgo-prototype >/tmp/static-cgo.out 2>&1 ||
  fail "static cgo prototype failed: $(cat /tmp/static-cgo.out)"
grep -q 'C-created pthread callbacks passed' /tmp/static-cgo.out ||
  fail "static cgo prototype did not finish: $(cat /tmp/static-cgo.out)"

printf 'smoking cgo with a C library dependency\n'
cgo-zlib >/tmp/cgo-zlib.out 2>&1 || fail "cgo zlib failed: $(cat /tmp/cgo-zlib.out)"
grep -q '^zlib .* roundtrip: 1024 -> ' /tmp/cgo-zlib.out ||
  fail "cgo zlib returned unexpected output: $(cat /tmp/cgo-zlib.out)"

echo "::vm-test::pass"
while :; do :; done
