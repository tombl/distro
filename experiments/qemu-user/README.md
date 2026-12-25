# Programs built for other CPUs

Unmodified AArch64 and x86-64 Linux programs running in a guest, under QEMU's
user mode. System calls go to our kernel. Hot code is compiled to Wasm while it
runs and loaded with `tmap()`; there is no JavaScript in it.

This is an experiment, not a package: nothing builds it yet, and the kernel here
has no `tmap()`. It becomes a recipe once `tmap()` and the build tool are both on
main. glib, meson, ninja and pcre2 need recipes for that.

## What we carry

[patches/qemu](patches/qemu) applies to upstream QEMU at 096b0687 (11.2.50,
22 December 2026): 41 files, +3,482 -20 lines.

| patch | lines | what |
| --- | --- | --- |
| 0001 | +429 -19 | user mode on a 32-bit Wasm host, with the interpreter (TCI) |
| 0002 | +97 | the guest's `fork()` |
| 0003 | +3,000 | the Wasm backend, unchanged, from Kohei Tokunaga's `wasm64-tcg-b-rebase` branch |
| 0004 | +584 -629 | that backend on a 32-bit host, with `tmap()` in place of Emscripten's JavaScript |

QEMU dropped 32-bit hosts in 11.0. We don't bring them back: only the pointers
are 32 bits wide, as on x32. Registers and guest addresses are 64.

glib needs [glib-no-fork.patch](patches/glib-no-fork.patch), because it can't be
built without `fork()`. pcre2 and zlib need nothing.

## How it works

- **Guest memory** is one block inside QEMU's memory, 256 MiB unless `-R` says
  otherwise. QEMU already hands out addresses in such a block, so the guest's
  `mmap()` only needed the last step replaced: `util/mman-wasm32.c`, 104 lines,
  copies files in and clears pages. musl is untouched.
- **`fork()`** is `clone()` with a function that enters QEMU's CPU loop: all of
  the guest's state is plain data, so our kernel's copy is enough.
- **Helpers** are called through a table with one entry per signature, in place
  of libffi.
- **Compiled code.** A block runs in upstream's interpreter 64 times. Then it is
  compiled together with other hot blocks, up to 64 in one module, and all
  threads use the same slots. Blocks jump to each other with tail calls. A thread
  that meets a block newer than its own table makes a system call first.
  Everything is unmapped when QEMU flushes its code buffer.

## Limits

- No page protection. A bad guest pointer reads or writes QEMU's memory, or
  traps, where Linux would send `SIGSEGV`. This is no security boundary, and
  programs that rely on faults fail. Self-modifying code isn't noticed.
- Signals arrive at system calls, so a loop without one can't be interrupted.
- `fork()` fails with `EOPNOTSUPP` once the guest has threads. Shared writable
  file mappings fail with `ENODEV`.
- Go programs reserve a large arena and need `-R 0x50000000`.
- Floating point goes through QEMU's software implementation, so it is slow.
- User mode only: the backend's fast path for a system's page tables isn't ported.
- Starting a foreign program by its name needs `CONFIG_BINFMT_MISC=y`, which our
  kernel doesn't set. It works unpatched, with [register.sh](register.sh). Without it,
  start each program as `qemu-aarch64 program`.

## Results

Measured 2026-12-25 on a shared desktop that was busy, so times carry about 30%
noise.

**Programs.** These run in Node, unmodified, and give the right answer:

| CPU | programs |
| --- | --- |
| AArch64, static | GNU hello, Debian's BusyBox (glibc; pipes and subshells), jq, sqlite3, ripgrep, fd (threads), uutils; gron and fzf (Go) with `-R 0x50000000` |
| AArch64 and x86-64, dynamic | Alpine 3.25.1's BusyBox and `apk`, with Alpine's own loader, musl and OpenSSL, in a `chroot` |

With `binfmt_misc`, `chroot alpine /bin/sh` gives a working shell of either CPU:
pipelines, `$(...)`, `sort`, `find`, `md5sum` and `apk info`, each its own
emulated process.

The benchmark on both CPUs, and hello, jq and fd on AArch64, also run in
Chromium, Firefox and WebKit.

**QEMU's own guest tests**, against what native qemu-user 11.1.2 prints and
returns. Tests that native itself fails, or that didn't build here, are left out.

| CPU | same | different |
| --- | --- | --- |
| AArch64 | 38 of 42 | `signals`, `testthread` and `pauth-1` pass, but print an order or a percentage that changes per run; `test-mmap` crashes natively and passes here |
| x86-64 | 38 of 43 | `signals`, `testthread`, `test-mmap` as above; `vsyscall` has no vsyscall page; `tb-link` never ends, because it changes code that another thread is running |

`munmap-pthread` makes 1,000 threads one after another and needs more than the
usual four seconds.

**Speed**, median ms in Node ([bench.c](tests/bench.c)), all
from one boot. "Wasm" is the same source compiled to Wasm by Clang.

| | Wasm | x86-64 | AArch64 | AArch64, interpreter only |
| --- | --- | --- | --- | --- |
| crc32 | 2.1 | 4.8 | 12.0 | 70.6 |
| sieve | 4.9 | 14.7 | 15.8 | 227 |
| fib | 0.6 | 10.6 | 12.7 | 83.2 |
| isort | 2.0 | 20.8 | 24.1 | 268 |
| matmul (floating point) | 1.8 | 20.0 | 57.5 | 268 |
| sha256 | 1.7 | 2.9 | 2.2 | 57.6 |
| vm | 1.2 | 19.7 | 14.3 | 99.3 |

As a geometric mean, translated code is 6 (x86-64) and 8 (AArch64) times slower
than Wasm, and 9 times faster than the interpreter. GNU hello takes 0.03-0.04 s.

**Size**, stripped:

| | raw | gzip -9 | brotli -9 |
| --- | --- | --- | --- |
| qemu-aarch64 | 4.41 MB | 1.02 MB | 0.88 MB |
| qemu-x86_64 | 1.84 MB | 0.64 MB | 0.57 MB |

## Keeping it up to date

Patch 0003 is an earlier version of a series that is still under review upstream
([version 4](https://ratatoskr.run/qemu-devel/2026/01/14421137/t), January 2026).
It targets 64-bit Wasm under Emscripten. When it is merged, 0003 disappears and
0004 becomes a change to upstream's file. Moving 0003 from the QEMU of
mid-2025 to that of December 2026 took eight one-line stubs, two macros and a
changed interpreter instruction list.

A 64-bit Wasm host would remove the 32-bit parts of 0001 and 0004, and give guests
more than 4 GB of addresses.

## Building and testing

```sh
git -C qemu checkout 096b0687 && git -C qemu am ../patches/qemu/*.patch
CC=... LLVM=... PKG_CONFIG_LIBDIR=... ./build.sh qemu out aarch64    # compiled code
./build.sh qemu out-tci aarch64 --enable-tcg-interpreter            # interpreter only
```

[tests/init.sh](tests/init.sh) prints an `/init` that runs guest tests from
`qemu/tests/tcg`, and [tests/compare.sh](tests/compare.sh) compares its output
with native QEMU's.
