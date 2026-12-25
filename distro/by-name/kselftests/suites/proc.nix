# proc: only the wasm port's own test. It needs a second CPU to keep busy, and
# skips (which fails the check) without one.
{
  dir = "tools/testing/selftests/proc";
  binaries = [ "proc-cpuinfo-busy" ];
  cpus = 2;
  run = ./proc-test.sh;
}
