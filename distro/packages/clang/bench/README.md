# Guest compiler benchmark

Measures the guest `clang` package against the same compiler running natively:
the same LLVM fork and version, the same target, and the same platform flags.

- `default.nix` (`clang-bench` in `internal.nix`) builds the fixtures. It makes
  a writable root disk that runs `guest-bench.sh` as `/init`, and the inputs:
  the sqlite 3.50.4 amalgamation preprocessed for the guest target (2.49 MB,
  needs no headers), `hello.c`, and zlib 1.3.1.
- `run-bench.mjs` boots the disk under Node. For each step the guest brackets,
  it reports wall time, host CPU time and host peak RSS.
- `native-bench.sh` runs the same steps with the build toolchain through the
  SDK's clang config. It needs GNU `time`, `bc`, `make` and a host `cc` on
  `PATH`.
- `analyze-prof.mjs` aggregates the `.cpuprofile` files that
  `node --cpu-prof` writes for the main thread and every worker.

Timing inside a Nix build is neither stable nor the point, so these run by
hand:

```sh
node run-bench.mjs --cpus 4 --steps "version hello exec sqlite-O0 sqlite-O2 zlib" \
  <lowland.machine>/dist/machine/index.js <vm-test.bootInitramfs> <writable copy of clang-bench.disk>
native-bench.sh <sdk> <clang-bench.inputs> 4 version hello exec sqlite-O0 sqlite-O2 zlib
```

Steps:
- `hello`: `clang -O2 -c hello.c` five times, then compile and link three times.
- `exec`: 100 spawns of an empty static program.
- `sqlite-O0` and `sqlite-O2`: `clang -c sqlite3.i` three and two times.
- `zlib`: `./configure`, `make -j4`, `make clean`, then `make -j1`.
