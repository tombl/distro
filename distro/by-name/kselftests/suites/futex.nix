# CUTOVER: goes when the kernel, the guest agent and their tests build from recipes.
# These harness tests need neither fork nor a shared mmap. Run their cases in
# the test process, as futex_requeue_pi_mismatched_ops already does.
{
  dir = "tools/testing/selftests/futex/functional";
  binaries = [
    "futex_requeue_pi_mismatched_ops"
    "futex_wait_wouldblock"
    "futex_wait_timeout"
  ];
  makeFlags = [ "CPPFLAGS=-DKSELFTEST_HARNESS_NO_FORK=" ];
  run = ./futex-test.sh;
}
