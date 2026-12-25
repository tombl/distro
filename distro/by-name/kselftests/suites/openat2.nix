# openat2: the syscall is always compiled in (no config gate). Only openat2_test
# is built — it validates the open_how struct and RESOLVE_* flag handling with
# plain syscalls and needs no process or memory primitive. The other binaries
# are held out (see openat2-test.sh): resolve_test needs mount namespaces +
# tmpfs, rename_attack_test needs fork().
{
  dir = "tools/testing/selftests/filesystems/openat2";
  binaries = [ "openat2_test" ];
  # The harness runs a fixture's cases in a fork. This one has no data, so check
  # for openat2() in each case instead.
  prepare = ''
    sed -i -E '
      /^FIXTURE\(openat2\)/,/^FIXTURE_TEARDOWN\(openat2\)/d
      /^TEST_F\(openat2, / {
        s/TEST_F\(openat2, /TEST(/
        n
        a\
    	if (!openat2_supported) SKIP(return, "no openat2()");
      }
    ' openat2_test.c
  '';
  makeFlags = [ "CPPFLAGS=-DKSELFTEST_HARNESS_NO_FORK=" ];
  run = ./openat2-test.sh;
}
