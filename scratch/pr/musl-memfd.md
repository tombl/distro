**This must not reach users before tombl/distro's main pins a kernel that includes https://github.com/tombl/linux/pull/159.** On an older kernel the call fails with "Function not implemented", and configure scripts would now find it and programs would use it.

C and C++ programs can use `memfd_create()` again: an in-memory file that they can seal and pass to other programs. Wayland clients share their pictures this way.

libc has always contained the function. Only its declaration and the `MFD_CLOEXEC`, `MFD_ALLOW_SEALING` and `MFD_HUGETLB` flags were hidden, together with `mmap()`. They move out of that block in `sys/mman.h`, and still need `_GNU_SOURCE`. `mmap()` stays hidden, and `shm_open()` and `shm_unlink()` are unchanged.

## Proof

I built this musl, and a test program that takes everything from `<sys/mman.h>`, with Clang 23.1.8 from https://github.com/tombl/distro/pull/588. With the musl which that PR pins now, the program doesn't compile. It ran in a Node guest on the host code of https://github.com/tombl/distro/pull/613:

| | Kernel before linux#159 | Kernel with linux#159 (`417f1bf4483d`) |
|---|---|---|
| `memfd_create()` | "Function not implemented" | works |
| Resize, read, write | can't be reached | works |
| Shrink, grow, write, future-write, exec and seal seals | can't be reached | each one enforced |
| Another program reads and writes it, by inheriting the descriptor or receiving it over a Unix socket | can't be reached | works |

All 68 checks pass. I haven't rebuilt or run any other package with this musl.

## Risks

- **A configure script that only tries to link the function already finds it**, because libc contains it. This change adds the scripts that also look for the declaration.
- **`MFD_HUGETLB` is declared, but not tested.** The kernel config has no huge pages.

Based on https://github.com/tombl/musl/pull/21, the commit that https://github.com/tombl/distro/pull/588 pins.
