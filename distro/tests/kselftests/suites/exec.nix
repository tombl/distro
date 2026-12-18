# exec: exec_creds execs from vfork and fork-like clone children with changed
# credentials and set-id images, which wasm runs in place or in a fresh worker
# (binfmt_wasm.c exec_in_place()). The suite's other binaries need fork(),
# python or the check-exec samples. The Makefile links every program with
# libcap, which only check-exec uses.
{
  dir = "tools/testing/selftests/exec";
  binaries = [ "exec_creds" ];
  makeFlags = [ "LDLIBS=" ];
  run = ./exec-test.sh;
}
