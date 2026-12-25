Reading a sparse file on tmpfs no longer uses memory for its holes. Before, `cat` on an empty 512 MB file took 512 MB, which the kernel could not get back until the file was truncated or deleted.

Without an MMU, tmpfs is ramfs, which read files through the page cache's generic code. That adds a page for every part of a hole it reads, and ramfs pages can't be reclaimed. This does what `mm/shmem.c` does: copy the pages that are there and return zeros for the rest. `splice()` and `sendfile()` behave the same way.

**Proof.** A test program, booted under Node with 2 CPUs. "Blocks" is what the file has allocated afterwards.

| Checked | `wasm` (6ef2b9e4596d) | This change |
|---|---|---|
| `read()` a 256 MB hole | 524288 blocks, 256 MB less free | 0 blocks, nothing used |
| `sendfile()` a 4 MB hole | 8320 blocks | 0 blocks |
| Read and splice a file of data and holes, in steps of 777 bytes to 1 MB | right contents, 640 → 1408 blocks | right contents, still 640 blocks |
| Read past the end, across the end, and to a bad address | right | right |
| Read a file while another thread truncates and rewrites it 3000 times | only zeros or written bytes | only zeros or written bytes |

Reading data costs the same (best of 9, from two boots each):

| | `wasm` | This change |
|---|--:|--:|
| `pread()` 64 bytes | 448 to 565 ns | 527 to 534 ns |
| `pread()` 4 KiB | 540 to 689 ns | 658 to 662 ns |
| `pread()` 64 KiB | 2.3 to 2.9 µs | 2.8 to 4.4 µs |
| `pread()` 1 MiB | 73 to 85 µs | 81 to 82 µs |
| `sendfile()` 16 MB | 1.58 to 1.68 ms | 1.77 to 1.83 ms |

@@SUITE@@

**With the other tmpfs changes**
- https://github.com/tombl/linux/pull/160 (size limit) merges cleanly. Without this change, a hole read counts towards the limit and can go past it. With both, reading a 64 MB hole on a 3 MB tmpfs leaves its free space as it was.
- https://github.com/tombl/linux/pull/154 (finding and punching holes) merges cleanly. A hole now stays a hole after it is read, which is the first risk #154 lists.
- https://github.com/tombl/linux/pull/151 (`O_DIRECT`) merges without a conflict but **then doesn't compile**, because both add `ramfs_nommu_read_iter()`. Whoever lands second should keep this one and drop #151's: this one never looks at `IOCB_DIRECT`.

**Open risks**
- `splice()` and `sendfile()` copy a hole through temporary pages, so they also copy any data that follows it in the same call. Data on its own is still spliced without copying.
- The test runs only under Node. It is not in distro yet: it will be added as a Node test on the new build system.

It needs no host change. Based on `wasm` and independent of the other open PRs.
