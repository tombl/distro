Programs in the guest are now compiled by Clang 23.1.8, and the shell and small tools move to BusyBox 1.38.0 and OpenSSL to 3.5.10. They land together because each one rebuilds every package.

- **The distro no longer passes platform flags to the compiler or linker.** Choosing `wasm32-unknown-linux-musl` now selects our exception handling, 8 MiB stack and 256 MiB memory limit by itself, so the SDK and the packages agree. A package's `maxMemory` works as before.
- **`pthread_cancel()` ends a thread that is blocked in a system call.** Before, the thread stayed blocked for ever.
- **Large buffers grow in place.** `realloc` used to copy the whole buffer at every step. A program that may use 256 MiB can now grow one buffer to 200 MiB; before, it stopped at 80 MiB.
- **A program that never frees memory no longer crashes when memory runs out.** `malloc` returns NULL instead. It also no longer hands out memory that the program got from `sbrk`.
- **Ctrl+Z works while a program is starting another one.** Before, it could hang the shell.
- **The Clang package you install in the guest is 23.1.8 too.** It no longer needs its own code for `thread_local` destructors.
- **Starting commands from the shell is more than twice as fast.** The BusyBox PR has the measurement.

**Reading order:** `distro/stdenv/platform.nix`, which loses the flags, then the pins. Most of the rest is tests.

**What it pins.** All of it is merged: https://github.com/tombl/llvm-project/pull/6, https://github.com/tombl/busybox/pull/8, and musl `master` with https://github.com/tombl/musl/pull/21 and https://github.com/tombl/musl/pull/33.

## Tests

All of `main`'s checks pass in CI, including Chromium, Firefox and WebKit. No check passes on `main` and fails here. These tests changed:

- `malloc-failure` assumed the order in which our old malloc reserved memory. It now checks what a program sees at its memory limit.
- `busybox-check-processes` also checks that a daemon lets go of its caller's output.
- `util-linux-check-pty` reads the signal mask without starting a program, because the new shell clears the mask once it has started one.
- The OpenSSL, Python and userland tests expect OpenSSL 3.5.10.

Three more tests cover the musl fixes: they cancel blocked threads, stop a program that keeps starting others, and grow a buffer to 200 MiB. They pass on this commit, and stay on the branch [`basic-init/musl-fix-checks`](https://github.com/tombl/distro/commit/f1cb142af1ec7659e11c2f4abfce8ed34b2f2e7a) until they become Node tests after https://github.com/tombl/distro/pull/691.

## Speed

Medians of three runs in one boot of each version, on 2 CPUs with nothing else running. `main` was at 9c96aed; this PR was on the same commit.

| Task | `main` | This PR | Change |
| --- | --- | --- | --- |
| BusyBox shell starts 50 programs | 3726 ms | 1804 ms | -52% |
| bash starts 50 programs | 3690 ms | 3790 ms | +3%, within the spread |
| bash loop, 300,000 steps | 1286 ms | 1242 ms | -3%, close to the spread |
| sort 200,000 lines | 757 ms | 582 ms | -23% |
| grep | 192 ms | 134 ms | -30% |
| gawk | 370 ms | 272 ms | -26% |
| sha256sum | 243 ms | 158 ms | -35% |
| BusyBox gzip | 532 ms | 363 ms | -32% |

Python wasn't measured. The malloc timings are in https://github.com/tombl/musl/pull/21.

## Size

Installed size of each package, for the same two versions. sed, socat, sqlite3, tar, vim and zstd weren't measured.

| Package | `main` | This PR | Change |
| --- | --- | --- | --- |
| bash | 4,462 kB | 4,464 kB | +0.0% |
| btop | 3,449 kB | 3,257 kB | -5.6% |
| busybox | 1,253 kB | 1,279 kB | +2.1% |
| bzip2 | 276 kB | 278 kB | +0.5% |
| coreutils | 12,592 kB | 12,688 kB | +0.8% |
| curl | 5,664 kB | 5,679 kB | +0.3% |
| diffutils | 874 kB | 879 kB | +0.5% |
| dropbear | 1,009 kB | 1,011 kB | +0.3% |
| erofs-utils | 960 kB | 963 kB | +0.4% |
| file | 11,312 kB | 11,312 kB | +0.0% |
| findutils | 1,272 kB | 1,275 kB | +0.3% |
| gawk | 3,974 kB | 3,977 kB | +0.1% |
| git | 25,966 kB | 26,027 kB | +0.2% |
| grep | 420 kB | 421 kB | +0.2% |
| jq | 2,452 kB | 2,457 kB | +0.2% |
| less | 486 kB | 487 kB | +0.3% |
| lua | 951 kB | 952 kB | +0.1% |
| make | 954 kB | 955 kB | +0.1% |
| openssl | 14,313 kB | 14,361 kB | +0.3% |
| patch | 264 kB | 266 kB | +0.7% |
| python3 | 83,697 kB | 83,719 kB | +0.0% |
| quickjs | 2,465 kB | 2,469 kB | +0.1% |
| util-linux | 22,098 kB | 22,159 kB | +0.3% |
| xz | 990 kB | 993 kB | +0.3% |
| zlib | 218 kB | 218 kB | +0.0% |
| musl | 2,594 kB | 2,595 kB | +0.0% |
| **All 26** | 204,965 kB | 205,142 kB | +0.1% |

## Open risk

A child process that shares its parent's memory and is killed inside `malloc` can leave a lock held, and the parent then hangs. https://github.com/tombl/musl/pull/21 describes it.
