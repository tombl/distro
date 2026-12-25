# Lowland on a single WebAssembly memory

## Current decision

**Retain NOMMU for release.** The experimental MMU branch now uses a single direct cache with 512 read/write pairs. A [Clang investigation](mmu-compiler.md) found that leaving a hot translation in a secondary bank could turn one cold conflict into millions of expensive accesses. Removing the bank more than halved the time to compile SQLite, but the warmed command still takes about 2.5× stock time.

The [load-time optimizer design](mmu-optimizer.md) reports the final two check-sharing experiments, the compiler and zlib comparisons, and the correctness obligations for an SSA implementation. The latest [encoder change](mmu-compiler.md#first-launch-on-the-ordinary-host) reduces first-launch time while emitting identical Wasm.

## Decision after the first performance gate

Keep the MMU on the experimental branch. **Keep NOMMU as the release baseline.** The two-bank runtime rewriter took 2.34× stock time on BusyBox grep, 1.62× on wc and 1.57× on sort. The first gate was 3.02×, 2.03× and 1.80× respectively. The speedup uses ordinary Wasm and the same single-memory ABI. The guest software and compiler are unchanged between the MMU variants. No threshold was specified, but sustained costs of this size still miss the practical goal.

The current Linux, musl and host take the MMU path exclusively. BusyBox still uses its [forkless configuration](../distro/by-name/busybox/package.nix). The package names that option NOMMU. Ordinary fork through arbitrary Wasm callers remains unfinished. Deleting this package option would remove the existing spawn path prematurely.

### Two changes to the hit path

1. Use separate 32-bit virtual page tags and displacements. The primary bank holds read and write pairs for 256 slots. The 512-entry victim bank keeps the old packed representation. Both together still cost 8 KiB per task. The kernel export user_tlb_v2 prevents an old layout from being used by a new host. At 64 MiB spacing, a two-page dependent chain takes 3.59 ns per link compared with 4.96 without the victim bank. The 1,024-page chain regressed from 11.02 to 12.92 ns per link versus the original packed layout.
2. Mark each inline miss branch unlikely with the [standard custom section](https://github.com/WebAssembly/branch-hinting/blob/main/proposals/branch-hinting/Overview.md). It changes no Wasm instructions. BusyBox grows from 3,684,940 to 3,866,503 bytes. In the inspected V8 pointer loop the hit now falls directly into the next iteration. Previously it jumped over the slow path. The [regression test](../packages/kernel/tests/mmu.test.ts) checks that metadata points to the right rewritten instructions after remapping functions and adding locals.

The [rewriter](../packages/kernel/src/mmu.ts) uses this fast path for static offsets up to 4096 bytes. The two-bank measurements used mask 0xff0. The code below shows the current mask. The chosen slot is independent of the allocation policy, physical frame and mapping type. An empty page-zero slot contains the tag for page one, which would have selected a different slot. Larger immediates first take a checked addition.

```text
slot = tlb + ((va >> 12) & 0x1ff0) + (write ? 8 : 0)
if unlikely(unsigned(load32(slot) xor va) > 65536 - extent)
    return slow_access(va, immediate, operands)
return original_op(va + load32(slot + 4), immediate, operands)
```

Matched Node comparison on the versioned cache, 30 observations across three independent boots per variant. Full polling. P50 / P90 / maximum milliseconds. The first stock measurement below provides the longer-term reference. The new runs alternate the hinted and unhinted hosts on a matching kernel.

| BusyBox | Separate words | Separate words with branch hints |
| --- | ---: | ---: |
| true | 13.71 / 14.63 / 16.41 | 13.91 / 14.45 / 14.87 |
| grep | 752.72 / 762.77 / 798.23 | 642.08 / 651.75 / 662.63 |
| wc | 303.31 / 308.69 / 326.85 | 257.68 / 262.26 / 265.00 |
| sort | 74.81 / 77.11 / 94.08 | 69.38 / 71.07 / 72.72 |
| gunzip | 24.84 / 26.71 / 34.55 | 24.25 / 25.25 / 27.99 |
| pipeline | 79.44 / 85.15 / 89.99 | 73.12 / 75.90 / 83.69 |

The CPU retired 253.8 instructions and 46.4 branches per input byte without hints versus 225.4 and 36.6 with hints. Front-end-bound slots fell from 28.73% to 20.01%. Branch misses rose from 0.083% to 0.110% of retired branches. This is primarily a code layout and instruction delivery win. Reversing the hints deliberately cost 72.7 cycles per byte versus 59.2 without hints and 50.1 with the intended hints. The dependent address load still exists.

### Browser rerun after the layout changes

Playwright on x86-64 Linux. WebKit here does not establish Safari performance on Apple silicon. The three MMU variants each ran in three boots with ten measured launches after three warmups. The earlier stock control is included for scale. Values are P50 / P90 / worst in milliseconds.

| Engine and command | Earlier stock | Packed | Split | Split plus hints |
| --- | ---: | ---: | ---: | ---: |
| Chromium grep | 277.44 / 283.19 / 320.82 | 847.28 / 856.40 / 868.61 | 774.95 / 784.67 / 797.54 | 674.25 / 684.10 / 708.59 |
| Chromium wc | 150.94 / 155.65 / 219.27 | 311.61 / 314.89 / 319.67 | 292.63 / 295.94 / 304.17 | 270.04 / 273.45 / 280.37 |
| Chromium sort | 40.93 / 43.59 / 69.82 | 73.58 / 75.41 / 77.67 | 70.24 / 71.53 / 74.42 | 65.94 / 66.55 / 74.16 |
| Chromium gunzip | 16.09 / 19.36 / 28.20 | 20.05 / 21.31 / 21.75 | 19.36 / 19.66 / 19.91 | 18.77 / 19.61 / 27.87 |
| Chromium pipe | 63.73 / 72.24 / 89.19 | 72.82 / 77.61 / 90.50 | 67.25 / 71.91 / 79.41 | 60.99 / 67.69 / 77.48 |
| Chromium true | 11.28 / 12.45 / 13.13 | 8.61 / 10.49 / 12.98 | 8.69 / 9.61 / 18.48 | 8.60 / 10.13 / 13.23 |
| Firefox grep | 309.78 / 314.90 / 328.74 | 931.42 / 945.92 / 965.04 | 903.74 / 914.54 / 929.88 | 912.70 / 920.56 / 933.54 |
| Firefox wc | 272.84 / 281.68 / 349.08 | 341.56 / 344.30 / 350.14 | 344.54 / 349.76 / 351.94 | 344.02 / 347.90 / 359.76 |
| Firefox sort | 60.08 / 63.56 / 66.18 | 82.12 / 86.90 / 87.48 | 81.50 / 84.86 / 89.42 | 80.80 / 83.28 / 94.02 |
| Firefox gunzip | 29.88 / 35.64 / 46.40 | 27.80 / 30.16 / 31.96 | 27.94 / 29.70 / 31.22 | 27.16 / 27.98 / 30.28 |
| Firefox pipe | 102.80 / 115.92 / 133.42 | 93.30 / 101.44 / 112.56 | 95.14 / 101.82 / 105.22 | 91.98 / 97.54 / 100.00 |
| Firefox true | 23.72 / 25.94 / 40.26 | 15.26 / 16.84 / 19.62 | 15.56 / 17.50 / 20.94 | 15.08 / 15.80 / 17.72 |
| WebKit grep | 281.78 / 345.64 / 467.84 | 750.40 / 758.82 / 806.08 | 683.96 / 688.40 / 691.24 | 678.74 / 685.38 / 730.30 |
| WebKit wc | 149.08 / 210.38 / 238.84 | 244.64 / 247.96 / 252.20 | 235.86 / 239.74 / 247.06 | 233.90 / 237.40 / 237.76 |
| WebKit sort | 48.24 / 85.90 / 120.82 | 66.68 / 71.64 / 80.20 | 64.50 / 66.26 / 74.92 | 63.98 / 66.04 / 67.76 |
| WebKit gunzip | 20.56 / 30.22 / 44.24 | 21.94 / 23.70 / 29.94 | 21.40 / 22.54 / 22.94 | 21.08 / 22.64 / 25.06 |
| WebKit pipe | 78.82 / 98.58 / 166.72 | 65.60 / 70.34 / 75.52 | 63.22 / 69.26 / 77.82 | 63.22 / 70.38 / 72.34 |
| WebKit true | 14.54 / 17.94 / 30.70 | 8.48 / 9.26 / 10.32 | 8.42 / 10.06 / 10.92 | 8.34 / 9.52 / 17.28 |

Most of the gain from the hint is specific to V8. Firefox grep was about 1% slower with the hint than with split tags alone, and Firefox wc remained slightly above the packed version. WebKit benefited mainly from the split layout. The ordinary hot loop still executes every permission check. Keep one byte-identical module for all three engines and avoid a browser sniff.

### Original 5 pm gate

The remainder records the original gate, including controls and limitations. The original source snapshot is available on the local lowland/mmu-gate branches. For the revised implementation use lowland/mmu.

There are two different performance problems. A pointer chain needs a translated address early. Throughput code needs many fewer instructions per guest operation. A correctly predicted branch can address the first problem. Making every branch predictable still leaves most of the second problem. The most consequential remaining experiment is whether a small, general rule for translating more work per check can close that gap across workloads and engines.

## Whole commands

Milliseconds, P50 / P90 / worst. Node 26.15.0, V8 14.6.202.34 on Linux x86-64, Core i9-12900KS. One virtual CPU, process tree pinned to logical CPUs 0, 2, 4, 6. Three independent boots per variant with rotated order and three warmups followed by ten timed observations per command per boot. Nearest ranks over 30 observations, correlated within boots. The maximum is an observation, not an estimated P99.

| Command | Stock Lowland | Simple MMU | MMU without polling |
| --- | ---: | ---: | ---: |
| true | 14.93 / 16.96 / 17.27 | 14.89 / 15.89 / 18.45 | 14.47 / 15.64 / 20.44 |
| grep -Fc, 64 MiB | 274.43 / 280.08 / 310.11 | 829.76 / 838.50 / 1164.80 | 731.09 / 769.05 / 1045.73 |
| wc -l, 64 MiB | 158.96 / 164.00 / 209.88 | 322.10 / 326.72 / 351.33 | 284.68 / 288.87 / 388.54 |
| sort, 1 MiB | 44.27 / 46.10 / 48.65 | 79.58 / 86.01 / 111.47 | 64.15 / 66.69 / 89.92 |
| gunzip, 1 MiB output | 21.05 / 22.68 / 25.00 | 26.57 / 29.02 / 37.44 | 25.32 / 26.49 / 29.39 |
| sh, grep to wc, 1 MiB | 74.70 / 80.33 / 89.75 | 87.42 / 97.92 / 113.33 | 77.72 / 86.36 / 92.90 |

The C timer uses guest CLOCK_MONOTONIC around posix_spawn through waitpid. It compares the entire output afterwards. The 64 MiB input has 524,288 records, one match in 16. PID 1 keeps BusyBox alive. These are resident-file runs including real exec, Worker startup, kernel copies and teardown. They exclude machine boot and fixture construction. The guest applet sources are unchanged, linked separately against each system's libc. Stock uses its existing exec path and engine caches. The MMU build can reuse an inherited compiled image by exact byte comparison. This measures the cost to a user of switching the whole stack. Use the within-MMU comparisons to attribute smaller deltas.

Baseline distro f8eadf29, Linux 4e884b98, musl faecef08. The Node gate used MMU Linux 6746874a with the ordinary MMU musl build c7886aa8. The current simple transform emits identical code to that experiment for both grep binaries, SQLite and the timer. Later kernel changes restore FUSE and EROFS functionality. No compiler pass or special BusyBox input path is in this comparison.

Removing polls saves about 12% of MMU grep and wc time and 19% of sort time. It leaves grep 2.66× stock. This control is unsafe on SMP. Turning off asynchronous signals alone would still require a way to make a user CPU release translations for an unmap. A single-CPU machine prepared to run until the next syscall can make a different trade-off.

### Browser measurements

Playwright on Linux x86-64. Actual Linux guest boots on the current kernel, with the same 30 observations and identical file contents across runs. The figures below are P50 / P90 / maximum ms for 64 MiB grep. These engines are the Playwright distributions, not measurements on a Mac or in branded Safari.

| Engine | Stock | MMU | Median ratio |
| --- | ---: | ---: | ---: |
| Chromium 156.0.8078.4 | 277 / 283 / 321 | 856 / 1,211 / 1,387 | 3.09× |
| Firefox 157.0 | 310 / 315 / 329 | 953 / 1,054 / 1,310 | 3.08× |
| WebKit 27.2 | 282 / 346 / 468 | 776 / 1,102 / 1,262 | 2.75× |

The three Chromium MMU boot medians were 856, 1,047 and 852 ms. The slow boot was also slower on true and sort. WebKit MMU boot medians were 1,057, 765 and 767 ms. All boots are included. The data do not distinguish tiering, host scheduling, thermal effects and mapping effects. On this evidence we cannot promise similar P50 and P90.

### Additional whole commands on the rebuilt kernel

A repeat of the above protocol using Linux ed76e9c9838e and distro 7e12d5f31 yielded 826.55 / 838.58 / 861.79 ms on grep and 320.73 / 326.13 / 342.82 on wc. The table shows additional guest processes timed through exit. The database has 65,536 rows with 160-byte payloads. Both SQLite paths run the same aggregate query. The mapped variant enables a 16 MiB window. A separate ext4 integration test checks the mapped database and shared WAL index in procfs, concurrent commit visibility and checkpoint integrity.

| Workload | Stock P50 / P90 / max ms | MMU P50 / P90 / max ms |
| --- | ---: | ---: |
| SQLite buffered | 21.79 / 23.86 / 24.27 | 35.63 / 36.91 / 37.42 |
| SQLite mapped | Unavailable | 32.52 / 33.41 / 36.85 |
| GNU grep, one 64 MiB scan | 48.45 / 49.70 / 51.73 | 120.66 / 123.25 / 129.85 |
| GNU grep, eight scans in one process | 263.49 / 267.21 / 271.63 | 653.86 / 660.43 / 690.90 |

Mapped SQLite saves about 9% within the MMU system. GNU grep lacks a live ancestor in this harness. Eight passes amortize launch and first compile, yet the median ratio stays near 2.5×. A cache alone cannot fix that.

### A shorter prediction check

Replace the second 4 KiB bank with 256 pairs of read/write prediction slots indexed by static instruction number. Each slot has an inverted virtual page base and a displacement. A single unsigned comparison detects wrong page and split accesses. An instruction can load both words independently of the input pointer. On miss, fall back to the ordinary VPN cache, and fill after a successful walk.

```text
if unsigned(va xor inverted_page) < 0xffff0000 + extent - 1
    return slow_access_and_fill(...)
return original_op(va + predicted_displacement, immediate, operands)
```

With the usual progress checks this reduced grep to 742 / 752 / 809 ms, wc to 285 / 290 / 310 and gunzip to 24.0 / 25.3 / 31.6. It increased sort to 89.7 / 92.4 / 105.3 ms. Measured grep instructions per byte fell from 277 to 237, with 33.2% of slots front-end bound and 1.35% memory bound. Reordering the operands and omitting polls yielded 642 / 665 / 797 ms for grep. These are real Linux commands, three boots per variant. The omission remains diagnostic.

This is still a candidate. It passed the ten four-vCPU smoke tests, but a zeroed entry matches the reserved highest virtual page. With the current hard physical cap and zero displacement this traps on the outer Wasm guard. That can change Linux signal behavior. An explicit empty check is the straightforward correction. No candidate gets permission from an unchecked predicted address. The simple branch keeps its VPN cache.

## What the CPU is doing

The original packed hit at the first gate used two read/write words per slot. For an access with a small constant memory offset, retain the immediate and include it in the checked extent. A carry or a page split goes to the precise helper. The outline below omits store-value spills.

```text
entry = load32(tlb + ((va >> 13) & 0xff8) + permission_offset)
if unsigned((entry << 16) xor va) > 65536 - extent
    return slow_access(va, immediate, operands)
return original_op(va + (entry & 0xffff0000), immediate, operands)
```

The low half of the word holds the VPN and the high half holds a page-aligned displacement. A mismatched tag sets a high bit in the XOR. Otherwise the result is exactly the page offset. A call-free hit uses a private word in the shared machine RAM. The slow path can try a second hash, walk a sparse Linux PTE atomically and call Linux for missing rights. Both banks together cost 8 KiB per task. The two hashes reduce deterministic conflict at a 32 MiB stride. A slot-zero sentinel prevents a cleared tag from matching VA zero.

A different formulation indexes by the starting page and compares a tag to the last byte's VPN. It needs to exclude a 33-bit carry and ensure the next page cannot equal the invalid tag, especially for a split from VPN 0 to VPN 1. In a four-sample screen the checked variant took 883 ms on grep and grew the module to 4.43 MB. The XOR formulation handles both conditions more compactly.

### Can prediction remove the address dependency?

Yes on dependent loads. A static instruction can index its prediction from a fixed offset relative to an instance global. Check the authoritative cache entry against the predicted displacement and current VPN while issuing the load using the prediction. A Wasm branch preserves the independent producer. A select can turn it back into a data dependency. No PFN needs to be embedded in code.

A transformed 16 KiB randomized pointer cycle with one resident user page, a nonzero displacement, and 30 batches of 2²³ links isolates the effect. The table shows actual V8 code in a component fixture with no kernel, invalidation or polling. Load stalls are EXE_ACTIVITY.BOUND_ON_LOADS cycles per link.

| Address producer | ns per link P50 / P90 | Cycles | Instructions | Load stalls |
| --- | ---: | ---: | ---: | ---: |
| Direct | 0.98 / 0.98 | 5.02 | 3.76 | 2.94 |
| VPN-indexed translation | 2.98 / 3.00 | 15.29 | 22.01 | 4.62 |
| Instruction-indexed tag and displacement | 1.31 / 1.38 | 6.81 | 17.98 | 0.71 |
| Independent displacement checked against the VPN entry | 1.20 / 1.21 | 6.23 | 25.01 | 0.39 |

The last row retires *more* instructions than the ordinary hit. In TurboFan assembly its predicted displacement comes from a fixed slot. The VPN-indexed load feeds a compare and branch, while the predicted register and VA feed LEA and the data load. The ordinary path feeds its VPN-indexed result to address formation. L1 miss stalls were at most 0.01 cycles/link. This supports the serial L1 dependency hypothesis. A stall counter measures cycles meeting an event predicate, not total load latency.

That same prediction with no polling took 829 / 926 ms for whole grep, versus 731 / 769 without prediction. An instruction-indexed tag and separate displacement took 684 / 713 ms but raised sort to 74 / 99 ms. With polling that design took 834 / 965 ms for grep. A second page at the same displacement kept the independent checked prediction at 6.25 cycles/link, while the last-page design rose to 12.51. In a separate engine-shell test an immutable predicted base won on a perfectly matching chain and lost on a shuffled 50% match. One fast identity mapping is a poor basis for an ABI.

A profile of actual Linux placements found that even the best single displacement in hindsight covered 62% of grep, 28% of sort, 50% of CRC32 and 99.8% of wc. For grep it covered exactly as much as predicting one hot VPN. The previous VPN per static site covered 99.7%, 90.8%, 99.8% and almost 100% respectively. Dropping state on every guest call reduced grep to 12% and wc to zero. These are locality counts. A predictor still costs instructions and needs invalidation.

### Whole-command hardware counters

Separate perf runs enabled after warmup, with four timed 64 MiB greps and intervening harness work. User-mode events include the Worker and kernel Wasm execution. Do not add percentages from different groups. The [Intel optimization manual](https://cdrdv2-public.intel.com/821612/248966-Optimization-Reference-Manual-V1-050.pdf), sections 2.4, 3.4.1 and 3.6.3, motivated the test. Memory disambiguation can speculate about older stores. It does not supply the result of the load that produces an address.

| Metric | Stock | Simple MMU |
| --- | ---: | ---: |
| Retired instructions per input byte | 81.3 | 277.0 |
| Cycles per input byte | 22.0 | 67.6 |
| Branches per byte | 16.9 | 46.5 |
| Mispredictions per retired branch | 0.215% | 0.089% |
| Retiring / bad speculation, % slots | 54.57 / 6.86 | 64.71 / 3.85 |
| Front-end / back-end bound, % slots | 19.89 / 19.07 | 29.10 / 4.59 |
| Memory bound, % slots | 3.97 | 2.28 |
| Load-bound cycles | 7.46% | 8.07% |
| Machine clears for memory ordering per KiB | 3.47 | 14.21 |
| L1 instruction data stalls, % cycles | 2.64 | 2.31 |
| iTLB walk active, % cycles | 0.36 | 0.14 |

PEBS with a four-cycle threshold marked 99.39% of 987 selected MMU loads as L1 hits. Only 355 samples carried positive latency weights, median 5 cycles. Address-blocked samples often carried zero weight. This is a biased sample and cannot establish an all-load latency distribution. No sysctl change was needed.

BusyBox grows from 1,248,459 to 3,905,107 bytes. The code section grows from 1,064,109 to 3,720,345, roughly 60 extra bytes per scalar site including shared costs. A small getc body grows from 46 to 285 bytes and runs roughly once per input byte. Front-end work matters, but L1i misses and instruction walks do not dominate. A shared-helper variant kept the binary to 1,294,251 bytes and took 1,377 ms for grep in a four-sample screen. Retiring 477 instructions per byte was too expensive. Returning a translated address from the byte helper instead of completing the access took 866 ms. These screens cannot rank small differences in miss handling.

### Giving the host every advantage

A separate WAT experiment on the stock kernel rewrote only scalar accesses in a private-memory BusyBox. All inputs hit the cheap arm. The second memory contains zero metadata. There is no real protection, COW, split-page service, shootdown or polling here. These are favorable comparisons of code shapes, not functioning alternatives. Same three-boot protocol.

| Shape | grep P50 / P90 ms | wc P50 / P90 ms |
| --- | ---: | ---: |
| Round-trip control | 270 / 277 | 147 / 155 |
| Declare a second memory | 268 / 274 | 146 / 150 |
| High-bit guard with unreachable cold arm | 304 / 315 | 196 / 200 |
| High-bit choice of memory with a real cold access | 413 / 430 | 222 / 237 |
| ASan-like page shadow, trap on failure | 441 / 452 | 246 / 249 |
| Unconditional displacement load and add | 430 / 445 | 242 / 248 |
| Perfectly predicted zero displacement, alternate load | 465 / 473 | 239 / 243 |
| Shadow selects private or shared memory | 472 / 482 | 241 / 248 |

Even perfect zero prediction loses to the simple dependent add on grep. The high-bit trap reserves half the address space, handles no exception and cannot support arbitrary MAP_FIXED. Keeping a private memory for every process also reintroduces the lifetime problem. The [Wasm memory API](https://webassembly.github.io/spec/js-api/index.html#memories) provides zeroed growth, sharing and waits. OS lazy commitment is an implementation detail. No stock API aliases two offsets, arbitrarily protects an interior page or resumes a trapped Wasm load. An out-of-bounds trap escaped a Wasm catch-all on all three engine shells. A poison displacement would need restart machinery and must prevent 32-bit wrap. [Memory Control](https://github.com/WebAssembly/memory-control) is not a shipping dependency.

## What I would retain

### Linux owns mappings and faults

One shared wasm32 memory per machine. Linux grows it and owns the page cache, VMAs, COW, anonymous memory and protection. Userspace sees virtual pointers through a Linux-specific memory ABI. The original minimum determines the initial mapping. The user window ends at 0xffff0000, `memory.size` reports the virtual window, holes fault, and a user `memory.grow` is rejected. This is an intentional ABI change. It cannot promise the behavior of an arbitrary module expecting growable private linear memory. The browser also has to provide sufficient space for RAM, kernel, page tables and page cache within that one memory.

Keep the 64 KiB geometry for bring-up. A 16-byte PGD indexes up to four sparse 64 KiB leaves. Keep software-managed translations disposable and independent of compiled images. Faults enter arch/wasm and Linux handle_mm_fault. Only present, permitted, young entries can hit, and a write also needs the write and dirty bits. Kernel copies use the actual page under its PTE lock and fix up faults after dropping the lock. Untouched file pages can remain in the page cache and use normal Linux COW. No special slow mapping mode for MAP_FIXED, file mappings or shared data.

A counted run of an earlier grouped grep saw 532,949,051 probes, 31 primary misses, 12 calls into the Linux fault export and 52,298 poll entries. This is a different build from the simple gate. Those calls are not a count of all kernel faults. More TLB entries, a fill log, large folios or an offset to separate two hot regions cannot save time spent proving over half a billion hits. Large folios help translation only if the cached certificate covers the larger extent with uniform permissions and valid invalidation. Keep 4 KiB guest pages on the comparison list for sparse COW and compatibility. They change allocation, stack and growth geometry. The host Wasm growth quantum can remain 64 KiB.

### Worker lifetime and preemption

A CPU publishes an mm and epoch before reading translations. Entry rechecks an mm generation and clears the owner-local cache on change. A restrictive flush publishes the new generation and waits for old user intervals to end before reuse. Leaving user mode relinquishes ownership before taking locks or blocking. A fault while resolving the second half of a split operation causes both addresses to be rechecked. This is the critical safety invariant. No physical pointer may live across a fault, callback or poll.

The rewriter charges a shared per-instance countdown at loop headers, calls and bounded straight-line intervals. The current default enters Linux every 4,096 checkpoints. Long bulk operations also make progress. This is a work bound, with no wall-clock guarantee. A worker suspended by the browser can still hold up an invalidator. Disabling signal delivery cannot remove that dependency.

Invalidating a task's TLB on interrupt is worth testing with a protocol for concurrent refill. A writer cannot just zero an owner-local cache while the reader can repopulate it, and a purely arithmetic loop could still block a flush. An atomic check at every access also makes some engines pay for unnecessary synchronization. Prefer a slow-path acknowledgment at a point where the Worker holds no raw address. Keep a sparse progress guarantee for code without memory traffic. Use Linux futex semantics for blocking user waits.

### Why the kernel stays direct

The kernel is linked for physical pointers. User access goes through arch helpers. SMP selects the contiguous percpu-km allocator through NEED_PER_CPU_KM. This lets the kernel boot and run without taxing every pointer access. The downside is real. A kernel `vmap` of two scattered pages cannot produce a coherent raw view. Refuse it. Ordinary vmalloc fallback uses page-aligned contiguous storage and can fail under fragmentation. Kernel modules and virtually mapped stacks are outside this configuration.

Five files outside arch/wasm changed. The general capability `ARCH_NO_KERNEL_VMAP` and its positive counterpart `KERNEL_VMAP` in mm/Kconfig distinguish a userspace MMU from kernel aliases. mm/vmalloc.c handles ordinary direct allocations and rejects unsupported aliases. fs/fuse/readdir.c and fs/erofs/{decompressor,zutil}.c use their existing contiguous paths based on that capability. No Wasm-specific code was added to these files.

This distinction was required by real failures. Both one- and four-CPU boots returned ENOMEM on uncached FUSE readdir and on a compressed EROFS mount when the generic paths requested an alias, even for one page. After the change both boots could enumerate 5,000 entries with 4 KiB and 1 MiB buffers and verify every byte in two 2 MiB EROFS files with 4 KiB and 256 KiB cluster limits. Instrumented runs found no vmap or vm_map_ram in those paths. Two DMA remap helpers still reference vmap. This is not proof that every device, filesystem or fragmented allocation works.

### Load once and reuse compiled code

Keep ordinary linked Wasm as the input to a validated binary rewrite at load time. No trusted compiler pass. Rewrite memory instructions, bulk operations, initialization, affected indices and progress checks. Keep most guest control flow intact. The implementation handles a subset, including scalar, SIMD and atomic operations. It rejects unsupported imports, extra memories, user growth and blocking waits outside the special initialization path. An unsupported module must fail closed. The transformer and all host paths still require a complete security audit before relying on them for hostile input.

Start with the Wasm object model and a small page-aligned data manifest. The optional [packer](../scripts/pack-wasm-data.mjs) produces an ordinary Wasm file with initial data that Linux maps privately at exec. The kernel can exclude the payload from compilation. Unpacked modules still have a translated initialization path. The experimental packer handles a specific linker convention. The loader cannot trust a packer to enforce isolation. A linker-emitted layout is a reasonable eventual producer. A thin ELF envelope is still attractive if standard program headers, dynamic metadata and Alpine tooling pay for it. Either way, the executable payload remains a typed Wasm module and PIC data pointers stay virtual.

Use one API for shared libraries and JITs. Map data, acquire an executable snapshot, transform, compile, bind imports and publish typed table slots. The existing proof uses a separate publish syscall after mprotect. It snapshots an RX region and binds an export. A raw pointer into a page is never callable. Existing slots retain their snapshot after replacement or unmap. This does not implement a dynamic linker, general dlopen or transparent self-modifying code. A real ld.so must handle symbol lookup, relocations, TLS, constructors, mutable state and lifetimes. Write protection or a write-TLB flag can force new publication when code changes. Ordinary data remaps should never trigger recompilation.

The current [image cache](../packages/kernel/src/images.ts) compares exact bytes and propagates compiled modules to child Workers, bounded to four recent entries and 8 MiB of source. Keep physical roots, displacements and mutable state out of the key. Scale via content identity plus transform ABI and enabled features. Persistent transformed bytes are useful even if a browser declines to cache compiled code. No persistent compiled-code hit across page loads was demonstrated. Treat compileStreaming on a stable response as an experiment. Keep JIT publication layered on the MMU.

### What ran

- On the rebuilt Linux kernel with four vCPUs, guest tests passed for anonymous zero-fill, file aliases, shared anonymous and file memory across Workers, buffered I/O coherence, private clone divergence, mprotect, MAP_FIXED, truncate SIGBUS, partial copies, remote access, RAM file operations, concurrent remapping and typed publication. The CPU-bound SIGALRM test and a SIGSEGV handler that repairs a mapping passed. See [mmap](../distro/by-name/basic-init/tests/mmap.c), [remapping](../distro/by-name/basic-init/tests/mmu-remap.c), [signals](../distro/by-name/basic-init/tests/mmu-signal.c) and [publication](../distro/by-name/basic-init/tests/publish.c).
- Earlier MMU builds passed CLONE_VM and CLONE_VFORK release at exec, failed exec followed by retry, posix_spawn, exec from handlers, shared futex and named semaphore tests, and SQLite on ext4. musl uses upstream mallocng, mmap and file-backed named semaphores. The production path has clone and spawn. It lacks general two-return fork.
- A separate narrow EH transform captured real C call chains and used a private Linux clone to resume in another Worker. It also exercised a second fork from a resumed path. At 65 frames the median no-fork time was 1,636 versus 1,573 ns per recursive call. The median through waitpid was 25.09 versus 19.60 ms, with outliers over 38 ms. Keep that cost out of the base path. The experiment has restricted live types, control flow and runtime state. It cannot handle general applications.
- The local kernel package passed 80 Node tests and TypeScript checking after simplification. The distro-wide flake and arbitrary non-LLVM compiler output have not been validated. No swap, general kernel virtual aliases, full dynamic linking, hostile-module isolation or native Safari measurement is claimed.

## Optimizations kept separate

A more complex Wasm-only comparison recognizes bounded numeric loops and uses a guard per page span with an ordinary fallback. In a separate 33-observation suite on 16 MiB data, cksum went from 57.74 ms direct to 91.78 ms with ordinary translation and 59.05 ms with spans. CRC32 went 54.32 → 88.88 → 55.97 ms. Inflate went 49.41 → 89.03 → 54.90 ms. The wc loop scarcely benefited. In the 64 MiB gate, the combined range and field variant took 736 / 756 ms for grep and 212 / 216 for wc. The shape is promising where one check can guard real work. It is deliberately absent from the simple branch.

The throwaway LLVM comparison, on separate runs, reached 1.045× direct for cksum, 1.098× for CRC32 and 1.194× for gunzip. Its trusted lowering is unsuitable for shipping. Both experiments are preserved on the local `lowland/mmu-spans` branch. Changed BusyBox line buffering and special libc scan markers are also excluded from the main comparison.

## Replay on the current branch

Use sibling Linux, musl and distro worktrees on the local `lowland/mmu` branches. Git source overrides read committed files. The normal remote pins still refer to the stock kernel and libc. Run from distro.

```sh
nix build --impure -f scripts/mmu.nix --cores 4 --max-jobs 2 \
  basic-init.tests.{mmap,mmu-remap,mmu-signal,publish,named-semaphore}
pnpm --filter=@lowland/kernel check
pnpm --filter=@lowland/kernel test
```

Build a timer with the matching SDK for each image. [bench-busybox.js](../scripts/bench-busybox.js) documents the host, guest and browser options. The benchmark records image hashes and raw guest timings. Use `--boots 3 --warmup 3 --samples 10` for a standalone run. For comparisons, alternate images across independent boots. Record CPU affinity, engine version, kernel hash and applet source whenever comparing results.
