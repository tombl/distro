# Building the toolchain in the guest

An experiment from 2026-12-24, on LLVM 22.1.8 at `7bed4a607`. Nothing imports it.

- `recipes.ts`: musl, Ninja, CMake, compiler-rt with libc++, Clang with LLD, and
  a whole seed made of them (`newSeed`). `musl2` and `runtimes2` use a Clang
  that a guest built.
- `cmake-posix-spawn.patch`: CMake starts programs with `posix_spawn()`.
  `exec_program()` and ctest still need `fork()`, and fail.
- `config-guess.patch`: LLVM's `config.guess` learns this machine's name.
- `run.ts`: runs a script in a machine with any number of CPUs and reports its
  time and memory. The kernel counts no process's memory, so it reads the sizes
  of the WebAssembly memories from `/proc/self/maps`.
- `compare-logs.py`: compares the times in two `.ninja_log` files.
- `repro/oom-hang.sh`: `tar` hangs when files in RAM use up the kernel's memory.
- `repro/fill.sh`: a file in RAM takes at least 64 KiB, the page size.

The recipes read archives, a configure script and one built Clang from
`/var/tmp/llvm-in-guest`, and kernel headers from the Nix store. Real recipes
would need pins for those.
