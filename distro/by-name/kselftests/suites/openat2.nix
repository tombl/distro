# openat2: the syscall is always compiled in (no config gate). openat2_test
# validates the open_how struct and the RESOLVE_* flags, and emptypath_test
# reopens a file by its O_PATH descriptor; both make plain syscalls. The other
# binaries are held out (see openat2-test.sh): resolve_test needs mount
# namespaces + tmpfs, rename_attack_test needs fork().
{
  dir = "tools/testing/selftests/filesystems/openat2";
  binaries = [
    "openat2_test"
    "emptypath_test"
  ];
  makeFlags = [ "CPPFLAGS=-DKSELFTEST_HARNESS_NO_FORK=" ];
  run = ./openat2-test.sh;
}
