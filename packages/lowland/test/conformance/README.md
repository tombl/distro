# Conformance

Runs three standard test suites in a guest and compares each result with the
same suite on native Linux with musl:

- **libc-test**, musl's own tests of its C library.
- **posix**, the Open POSIX Test Suite.
- **ltp**, the Linux Test Project's system call tests.

```sh
node packages/lowland/test/conformance/run.ts            # everything
node packages/lowland/test/conformance/run.ts posix --match 'sem_'
node packages/lowland/test/conformance/run.ts --quick --shard 1/4
```

It exits with 1 when a result isn't the one in `expected.tsv`, and prints the
test's output. The first run compiles the suites in a build machine; later ones
take them from the build cache.

## Expected results

`expected.tsv` lists every test that doesn't pass on both sides: its result on
native Linux, its result here, and the cause. A test that isn't listed must
pass. After a fix, `--update` records the new results and keeps the causes. Fill
in the cause of each new row. The full run was on Linux 7.3.11, and only the
`--quick` tests ran again on 7.4.

`--native` runs the same programs in a KVM guest with nixpkgs' kernel and musl.
It needs Nix and `/dev/kvm`, and only has to run again when the suites, Linux or
musl change.

`slow.txt` lists the tests that took more than a second. They mostly sleep, or
hang until they are killed. `--quick` leaves them out.

`skips.ts` lists what can't apply, and isn't counted: whole areas such as kernel
modules, and tests that need `fork()` or `mmap()`.

## Causes

Most likely to matter to a real program first.

| Cause | Meaning |
| --- | --- |
| native | It fails on native Linux, because of musl, GCC or the test. |
| signature | A function is called through a pointer of another type, such as `void *worker()` as a thread or `pthread_mutex_unlock` as a cleanup handler. WebAssembly traps. |
| config | A kernel option is off, such as inotify, fanotify, IPv6, Landlock or AIO. |
| shm | `shm_open()` finds no `/dev/shm`. |
| loop | A thread that makes no system calls can't be interrupted, not even by `SIGKILL`. |
| tmpfs | tmpfs is the simple one for kernels without an MMU: no size limit, leases, file flags or option checks. |
| direct | `O_DIRECT` and `vmsplice()` need to pin the program's memory, which the kernel can't, and fail with `EFAULT`. |
| altstack | `sigaltstack()` fails with `ENOSYS`: handlers run on the stack the engine manages. |
| sysvipc | System V message queues, semaphores and shared memory are off in the kernel. |
| clone3 | `clone3()` stops the machine. |
| maps | `/proc/self/maps` is empty. |
| limit | It needs more than the 256 MiB a process gets. |
| fork | It starts a child with a raw `clone()` that returns twice, as `fork()` does. |
| mmap | It finds out that `mmap()` or `brk()` is missing as it runs. |
| memory | It passes a bad pointer and expects `EFAULT` or `SIGSEGV`. Every address below the size of the memory is valid here, also 0. |
| timing | It races with another thread, or measures time in a way that a busy host breaks. |
| removed | Linux 7.4 removed the feature. The native results are from 7.3. |
| arch | It only knows other processors. |
| test | The test itself is wrong, or our port of it is. |

A result of `flaky` isn't checked.
