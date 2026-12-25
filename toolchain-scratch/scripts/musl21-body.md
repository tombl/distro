**This PR is four commits. Merge it with "Create a merge commit", not squashed**, so that `master` keeps each of them.

For users:

- Growing a large buffer no longer copies all of it at every step.
- Programs that use `setjmp` link with LLVM 23.
- `pthread_cancel()` ends a thread that is blocked in a system call.
- Pressing Ctrl+Z while a program such as `make` starts another one no longer hangs the shell.

**The four commits**

- [6be32897](https://github.com/tombl/musl/commit/6be32897) replaces our changed copy of mallocng, and https://github.com/tombl/musl/pull/18.
- [01e210e9](https://github.com/tombl/musl/commit/01e210e9) defines the `longjmp` exception tag, which LLVM 23 leaves to the libc (https://github.com/tombl/musl/pull/19).
- [e101ed18](https://github.com/tombl/musl/commit/e101ed18) lets the cancel signal interrupt a system call (https://github.com/tombl/musl/pull/20).
- [eceff12d](https://github.com/tombl/musl/commit/eceff12d) keeps a `posix_spawn` child from stopping before it has run its program. The child notes the signal, and its parent sends it again afterwards. BusyBox has the same fix for the programs it starts itself: https://github.com/tombl/busybox/pull/8.

## malloc is upstream's again

`malloc.c`, `free.c`, `realloc.c` and `meta.h` are now exactly as upstream has them. They call `mmap`, `munmap` and `mremap`, which are macros in mallocng's own `glue.h`, over the arena in `wasm32/map.c`. **Only mallocng sees them.** Programs still have no `mmap`, and the build checks that a program calling `mmap`, `munmap` or `mremap` fails to link.

| Lines added/removed against upstream | before | after |
| --- | --- | --- |
| `malloc.c` | 30/35 | 0 |
| `free.c` | 9/1 | 0 |
| `meta.h` | 11/1 | 0 |
| `realloc.c` | 0 | 0 |
| `glue.h` | 7/1 | 20/0 |
| `wasm32/map.c`, our own file | 150 lines | 183 lines |

"Before" is this PR's previous version, bcb4bba1.

Upstream makes some of these calls without malloc's lock, so the arena has its own lock, always taken after malloc's.

## Speed

The new version isn't measurably slower. Times are ns per `free` and `malloc` pair, as median [range], in a guest on 2 CPUs with nothing else running. "Before" is bcb4bba1 and "after" is eceff12d, in alternating rounds. p is from a rank test.

| Threads | Size | Before | After | Change | p | Rounds |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 16 B | 46.4 [42.6-54.3] | 45.7 [43.0-51.2] | -2% | 1.00 | 8 |
| 1 | 4 KB | 91.8 [89.8-93.5] | 94.0 [91.4-95.8] | +2% | 0.02 | 8 |
| 1 | 32 KB | 428 [420-857] | 440 [426-476] | +3% | 0.33 | 8 |
| 1 | 64 KB | 946 [913-2029] | 965 [907-973] | +2% | 0.65 | 8 |
| 2 | 16 B | 115 [38-125] | 104 [97-114] | -10% | 0.19 | 8 |
| 2 | 4 KB | 222 [111-247] | 227 [119-275] | +2% | 0.51 | 8 |
| 2 | 32 KB | 809 [469-889] | 748 [641-876] | -8% | 0.72 | 8 |
| 2 | 64 KB | 1513 [541-1832] | 1638 [1505-2599] | +8% | 0.10 | 8 |
| 4 | 16 B | 161 [57-180] | 150 [57-162] | -7% | 0.23 | 8 |
| 4 | 4 KB | 256 [94-322] | 296 [131-323] | +16% | 0.13 | 8 |
| 4 | 32 KB | 937 [463-1103] | 971 [400-1029] | +4% | 0.96 | 8 |
| 4 | 64 KB | 1335 [1102-1579] | 1269 [1188-1398] | -5% | 0.57 | 8 |
| **2** | **64 KB, repeated** | 1519 [941-1681] | 1481 [1342-1849] | -3% | 0.28 | 24 |
| **4** | **4 KB, repeated** | 279 [107-373] | 284 [228-456] | +2% | 0.38 | 24 |

The two largest slowdowns in the first run were repeated with more rounds and went away. The only row below p = 0.05 is 4 KB in one thread, at about 2 ns; one such row in twelve can be chance.

Larger blocks got faster. These were measured before the last fix to this commit, for programs that call `sbrk` at the same time:

| | Before | After |
| --- | --- | --- |
| 128 KB, four threads | 10.5 µs | 6.7 µs |
| 1 MB, four threads | 173 µs | 57 µs |
| grow a buffer to 32 MB by 8 KB | about 8 ms | about 7 ms |

On `master`, growing that buffer takes 8.5 s, because every step copies it.

## Tests

On eceff12d in a guest, these pass: `malloc`, `malloc-thread`, `malloc-failure`, `realloc-large` (growing a buffer to 200 MiB), `brk`, `clone-memory-limit`, `clone-multithreaded-no-vm`, `user-memory-growth`, `user-memory-rlimit`, `remote-memory`, `pthread-getattr-main`, `posix-spawn-stress`, `spawn-stop`, `cancel-blocked` and `setjmp`.

`malloc-failure` is a changed version of that test, on distro branch `basic-init/malloc-failure-at-limit`. The one on `main` assumed the order in which our old `malloc.c` reserved memory, so **the distro change that pins this commit needs the new test too**.

Two scratch tests also pass. One resizes many buffers in several threads and checks their contents. The other allocates from 1100 children that share the parent's memory, 300 of which are killed while they do.

Before the Ctrl+Z fix, stopping `make` in a loop of program starts got stuck. With it, 300 stops all worked. That was measured on the previous version of this PR, and the commit is unchanged.

## Open risk

A child that shares its parent's memory (`CLONE_VM`) and is killed inside `malloc` can leave a lock held, and the parent's next `malloc` then hangs. musl on native Linux has the same problem with malloc's lock. Here it also applies to the arena's lock and to `sbrk`'s. Today such a kill only takes effect at a system call; https://github.com/tombl/linux/pull/169 would let it land at any instruction. Threads of one process aren't affected, since a kill ends all of them.

## Merging

- `master` no longer links with LLVM 22 after this. https://github.com/tombl/distro/pull/588 brings Clang 23 and moves the pin.
- https://github.com/tombl/musl/pull/18, https://github.com/tombl/musl/pull/19 and https://github.com/tombl/musl/pull/20 are closed with a link to this PR once `master` has all four changes.
