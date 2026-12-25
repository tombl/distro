A static program that never calls `free` gets a simpler malloc from musl, `__simple_malloc`. On wasm it had two bugs:

- **It crashed when memory ran out.** Now it returns NULL with ENOMEM, and the program carries on.
- **It could return memory the program already used.** If the program called `sbrk` itself between two mallocs, both could end up with the same memory. Now their memory stays apart.

Upstream's part of the function is upstream's text again. wasm gets its own short loop, which looks at where `sbrk` put the block and starts a new area if it isn't next to the last one. All that differs from upstream in `lite_malloc.c` is now added lines.

## Proof

| Case | `master` | This PR |
| --- | --- | --- |
| malloc beyond the memory limit | crashes (`unreachable`, signal 11) | NULL, ENOMEM; the next malloc works |
| malloc of nearly 2 GB | crashes the same way | NULL, ENOMEM; the break hasn't moved and an earlier block is intact |
| malloc of nearly 2 GB, program allowed 3 GB | the first returns 2 GB, the second crashes | NULL, ENOMEM; the break hasn't moved |
| malloc and `sbrk` in turn | malloc returns memory past the break, and returns the program's `sbrk` memory | every block and every `sbrk` buffer keeps its contents |
| lock after a failed malloc, on both failing paths | not run | released |

**How the tests were run.** Each one booted as the only program in a Lowland guest, built from distro `main` with Clang 22. The "`master`" column used the musl that distro `main` pins, whose `lite_malloc.c` is the same as `master`'s. The other column swapped in this commit and nothing else.

The tests are `brk.c` and `user-memory-rlimit.c` on the distro branch [`basic-init/malloc-without-free`](https://github.com/tombl/distro/commit/09166b899f1d723824a019c301162548fe50cac0). They stay on that branch until a Node test can run them, after https://github.com/tombl/distro/pull/691. Some rows come from scratch variants of them: the 3 GB program, the returned `sbrk` memory, and the lock, where libc's locking was switched on by hand because a program with one thread skips it.

`malloc`, `malloc-thread`, `malloc-failure`, `user-memory-growth`, `boot` and `threads` also pass with this commit.

## Open risks

- This hasn't run with Clang 23 yet. https://github.com/tombl/distro/pull/588 brings that, and will pin a `master` that has this PR and https://github.com/tombl/musl/pull/21. The two merge cleanly in either order.
- A program allowed 3 GB can no longer get one block of almost exactly 2 GB from this malloc. Upstream's mallocng refuses that size too.
- If a program calls `sbrk` itself, the unused rest of malloc's last area is lost.
