# Lowland memory instructions in real commands

I counted original user Wasm instructions on a real 1-vCPU MMU guest in Node. The BusyBox binary predates the input batching changes. SQLite has WAL and mmap enabled. These are event counts. The profiler adds large private counters and its elapsed times are unusable.

**The most useful optimization boundary is the short path through a function.** A whole-function leaf test misses almost every wc access because getc_unlocked has one rare call. Guarding a short sequence of loads from the same object can help, especially along the fallthrough side of conditional exits. Static stack and global shortcuts alone have little reach. A one-page cache shared by all sites behaves very differently from per-instruction locality.

## What actually executed

Values after the counts are percentages of dynamic scalar and atomic memory operations, excluding bulk operations and the emitted translation machinery. Columns overlap. The last column includes an address consumed directly from an earlier load or computed from that load in a local straight-line trace. More dependencies can pass through calls, loops and branch joins.

| Command | Accesses | Distinct sites | Top 10 sites | Fixed image VA | SP + const | ≤64 instructions, no calls | ≤64 instructions, rare calls | Load-dependent |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| grep -Fc, 64 MiB | 759,048,278 | 745 | 48.77 | 2.49 | 2.19 | 0.14 | 35.86 | 17.83 |
| wc -l, 64 MiB | 270,140,980 | 566 | 99.47 | 0.00 | 0.15 | 0.00 | 99.59 | 24.84 |
| sort, 1 MiB | 48,730,955 | 736 | 37.61 | 6.05 | 3.00 | 11.86 | 20.68 | 7.44 |
| gunzip, 1 MiB output | 10,684,973 | 955 | 43.34 | 0.01 | 0.10 | 19.63 | 19.63 | 13.06 |
| SQLite buffered | 14,117,454 | 6,640 | 15.78 | 0.31 | 0.06 | 0.40 | 2.76 | 19.67 |
| SQLite mapped | 13,839,934 | 6,808 | 16.10 | 0.07 | 0.12 | 0.01 | 2.58 | 19.85 |

A rare-call function has at most one executed direct or indirect call per 100 entries, including zero. This retrospective measure motivates a static test for a short path that returns before a cold call. Regardless of function size, those functions contain 48.59%, 99.59%, 50.11%, 43.37%, 13.88% and 13.62% of the six workloads respectively.

* **grep and wc** each call getc_unlocked 67,108,865 times. It calls __uflow just 65,537 times. It loads FILE+4 and FILE+8, conditionally exits, stores FILE+4, then reads a byte through the earlier pointer. This is 35.3% of all grep accesses and 99.3% of wc. The wc_main loop at 0xd7a04 enters 67,108,865 times despite having no loads itself on that path. In grep, bb_get_chunk_from_file at 0x57b5 repeats just as often. The allocator's alloc_slot and nontrivial_free contribute another 25.9% of grep accesses.
* **sort** enters compare_keys 1,254,854 times and get_key 2,509,708 times. The four get_key loads at 0xb48f4 through 0xb490c read offsets 4, 8, 12 and 16 from the same parameter, with a br_if after each of the first three. All four execute 2,509,708 times each. This explains the extra opportunity from conditional fallthrough.
* **gunzip** spends 56.0% of memory operations in inflate_codes, 23.7% in fill_bitbuffer and 19.6% in crc32_block_endian0. The CRC loop at 0x1f775 enters 1,048,609 times. The paired stream byte and data-dependent table reads execute 1,048,576 times each. The fill_bitbuffer loop at 0x20cab enters 801,753 times. The function makes only 17 calls across 513,023 entries.
* **SQLite** enters the sqlite3VdbeExec interpreter loop at 0x4486b 458,778 times buffered and 458,784 mapped. That lexical loop alone accounts for 52.92% and 53.99% of all memory accesses. A single indirect call executes 196,608 times in each run. The aggregate reads 65,536 records. Even with mmap, memory.copy still moves 10,491,707 bytes, compared with 10,487,559 buffered. Mapping cannot remove all application-level copying.

## Same-base reuse

These are fractions of all dynamic accesses. Grouped means a site belongs to a static group of at least two accesses using the same symbolic base within a 64-byte span. Tail excludes the first access to the group. Rights excludes the first write if only reads have occurred so far. The trace columns allow conditional branches followed along their fallthrough path through the next join. No group crosses a call, loop header, atomic, bulk operation, control join or unconditional transfer. A group spans at most 128 original instructions.

| Command | Basic block grouped | Tail | Rights | Trace grouped | Tail | Rights |
|---|---:|---:|---:|---:|---:|---:|
| grep | 36.59 | 21.07 | 18.76 | 51.45 | 33.78 | 22.50 |
| wc | 50.22 | 25.23 | 25.16 | 75.06 | 50.07 | 25.18 |
| sort | 17.84 | 9.81 | 7.25 | 43.38 | 28.54 | 23.76 |
| gunzip | 50.21 | 33.13 | 27.77 | 50.23 | 33.14 | 27.78 |
| SQLite buffered | 37.23 | 21.81 | 15.86 | 52.03 | 28.50 | 22.54 |
| SQLite mapped | 36.87 | 21.53 | 15.59 | 51.83 | 28.27 | 22.30 |

These identify candidate redundant walks. Actual code must guard page boundaries and address overflow, revalidate after a slow path or poll, and preserve fault order. In particular, it cannot require a writable page for an earlier read simply because a later store is possible. A candidate can guard for a writable, already dirty PTE on the speculation path and otherwise fall back to the original sequence. The data support measuring that case on getc_unlocked. The table gives no direct speedup estimate.

## Locality and address ranges

All page numbers here use virtual addresses and 64 KiB pages. Same site compares with the previous execution of that instruction, even across calls and returns. Last page and LRU2 compare against a shared history across all scalar/atomic instructions of this command, including its callees. These idealized hit fractions ignore permissions, invalidations, bulk operations, crossings, context switches and actual cache costs. The two region columns use observed effective addresses, including indirect pointers. The first covers linear stack addresses below 8 MiB and the second covers initial data through the image minimum.

| Command | Same site, same page | Same site, exact VA | Last page | LRU2 | Stack region | Image data |
|---|---:|---:|---:|---:|---:|---:|
| grep | 99.73 | 38.30 | 76.93 | 89.00 | 5.95 | 10.30 |
| wc | 100.00 | 75.18 | 99.76 | 100.00 | 0.17 | 0.00 |
| sort | 90.84 | 52.57 | 50.12 | 74.53 | 12.59 | 16.35 |
| gunzip | 99.99 | 67.71 | 69.53 | 95.02 | 0.35 | 2.24 |
| SQLite buffered | 99.63 | 63.99 | 80.40 | 92.78 | 0.11 | 4.79 |
| SQLite mapped | 99.93 | 65.46 | 80.00 | 91.08 | 0.22 | 4.54 |

## How to reproduce this local experiment

Use the saved sibling artifacts in /home/me/lowland-mmu. The sample host is specific to the snapshot of the transformer in smp-pkg. The Node bench is from local distro commit 3bc8ca9bc. This profiling code lives outside the shipped runtime. The extra unshared memory stores counters only and never backs a guest mapping. Node v26.15.0, WABT 1.0.41, Python 3 and cpio were used.

    cd /home/me/lowland-mmu/access-profile
    test -d ../profile-pkg || cp -a ../smp-pkg ../profile-pkg
    python3 instrument.py
    bash run true grep wc sort gunzip sqlite mmap
    taskset -c 16-23 python3 classify.py
    python3 report.py

Each command boots separately, verifies exact output and guest exit status, and saves the exiting command's counters using its image size as selector. The live shell, timing parent, kernel and generated translator helpers do not contribute user memory sites. The entire command from original module initialization through exit is included. One invocation suffices for counts on this fixed input. Two simpler counter builds gave the same totals. Repeated samples and percentile timing use the independent, uninstrumented bench.

Each 64-byte slot in *.bin.gz is indexed by the original module byte offset. The first 64-bit value counts executions. For memory.copy, memory.fill and memory.init the second counts bytes. For scalar and atomic accesses the remaining fields record per-site same-page, stride, last VA, exact repeats, region counts and global locality. The first slot holds the two previous distinct page tags. Function starts, loop headers and calls also carry execution counts. A bytewise comparison through the original code section verifies the separately built names. The analyzer matches every observed site to disassembly, checks the inferred fixed and stack references against their runtime address ranges and counts grouped and dependent sites with execution weights. It tracks constant offsets, local copies and single-definition stack aliases from the prologue. It drops symbolic state at joins and calls. Unclassified addresses remain in the denominator. This is a targeted analysis of these linked modules and does not attempt a general Wasm dataflow proof.

Full details including top 30 sites, 20 loop headers and calls, execution frequencies, opcodes and symbol indices are in *.summary.json. The byte-for-byte code matches use busybox-syms/named and sqlite-syms/bin/sqlite3 built by named.nix. SHA-256 identifiers for the original inputs are in inputs.sha256.
