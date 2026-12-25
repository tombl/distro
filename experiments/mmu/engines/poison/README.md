# Poisoned displacement loads and 2 MiB translation entries

**Removing the guard helped streaming reads. It barely affected either dependent loop.** Branchless address translation still puts a table load on the critical path before each guest load. The 2 MiB entries helped when a small buffer was deliberately spread across a large virtual address range. For sequential code, translating spans with regular guards delivered more than removing the branch.

These are isolated, warmed x86-64 Wasm shell measurements. They give optimistic costs for resident, immutable, owner-local read displacement tables. They exclude Linux, dynamic invalidation, page allocation, faults and browser scheduling. The branchless designs are **nonresumable on a miss**. No missing page was accessed during testing.

## Results

P50/P90 in nanoseconds per dependent link, 32-bit stream word or CRC input byte. Direct uses physical pointers. Guarded uses one loaded displacement with the low bit reserved for an invalid entry and a branch to a cold imported miss function. Poison uses the non-wrapping immediate scheme below. Span translates aligned 1024-byte chunks with an ordinary guard. The CRC span version also translates the aligned 1024-byte table once per chunk.

| Workload | Engine | Direct | 64 KiB guarded | 64 KiB poison | 2 MiB guarded | 2 MiB poison | 64 KiB span |
|---|---|---:|---:|---:|---:|---:|---:|
| 8 KiB ring | V8 | 0.964/0.981 | 2.704/2.730 | 2.703/2.725 | 2.705/2.746 | 2.702/2.711 | — |
| 8 KiB ring | Ion | 0.962/0.973 | 2.731/2.762 | 2.701/2.712 | 2.717/2.746 | 2.701/2.708 | — |
| 8 KiB ring | OMG | 0.964/0.986 | 2.894/2.948 | 2.701/2.751 | 2.897/2.980 | 2.701/2.755 | — |
| 1024 aliases | V8 | 0.964/0.984 | 4.746/4.865 | 4.734/4.840 | 2.706/2.756 | 2.706/2.759 | — |
| 1024 aliases | Ion | 0.962/0.973 | 4.803/4.875 | 4.752/4.837 | 2.746/2.762 | 2.704/2.731 | — |
| 1024 aliases | OMG | 0.974/0.990 | 4.969/5.037 | 4.742/4.947 | 2.922/3.007 | 2.719/2.809 | — |
| 16 MiB ring | V8 | 96.447/101.101 | 97.671/102.815 | 98.493/103.561 | 97.847/103.065 | 97.781/102.671 | — |
| 16 MiB ring | Ion | 94.984/101.695 | 97.561/103.725 | 97.606/103.706 | 97.531/102.779 | 97.453/104.213 | — |
| 16 MiB ring | OMG | 17.978/71.675 | 19.882/67.340 | 19.282/66.360 | 19.457/61.645 | 19.297/55.757 | — |
| i32 stream | V8 | 0.201/0.222 | 0.449/0.506 | 0.352/0.425 | 0.448/0.517 | 0.350/0.380 | 0.201/0.218 |
| i32 stream | Ion | 0.221/0.273 | 0.548/0.562 | 0.412/0.432 | 0.547/0.564 | 0.411/0.431 | 0.218/0.252 |
| i32 stream | OMG | 0.114/0.118 | 0.491/0.507 | 0.334/0.342 | 0.492/0.499 | 0.335/0.344 | 0.101/0.107 |
| CRC32 | V8 | 1.932/1.980 | 3.694/3.727 | 3.692/3.725 | 3.682/3.712 | 3.674/3.720 | 1.931/1.968 |
| CRC32 | Ion | 1.935/1.973 | 3.722/3.772 | 3.691/3.760 | 3.716/3.764 | 3.704/3.751 | 1.970/2.008 |
| CRC32 | OMG | 1.937/1.980 | 3.709/3.762 | 3.699/3.751 | 3.699/3.780 | 3.704/3.764 | 2.140/2.180 |

* For the stream, 64 KiB poison cut the guarded median by 22% on V8, 25% on Ion and 32% on OMG. With a guarded span the stream ran close to direct. Small reversals relative to direct are sensitive to instruction scheduling and loop shape.
* The CRC recurrence follows the unmodified BusyBox crc32_block_endian0 loop at module offset 0x1f772 in the earlier profile. Each step uses a byte and a dependent 32-bit lookup. Guarded spans recover most of the difference from direct, while poison alone barely changes the median.
* All engines went from a roughly 0.96 ns hot direct link to a roughly 2.70 ns branchless translated link. The 16 MiB random ring was noisy. Its direct OMG median was 17.98 ns but its P90 was 71.68 ns and max was 89.46 ns. Even direct memory time shifted considerably between the separate engine runs, so those rows do not support a cross-engine ranking.
* A second branchless variant reserves the top logical page of physical RAM as a hole. The 64 KiB stream medians with that scheme were 0.351/0.361/0.335 ns for V8/Ion/OMG. A second guarded control branches to unreachable instead of a recoverable miss function. Its medians were 0.385/0.450/0.385 ns. All variants and min/max appear in times.csv and summary.json.
* The alias test deliberately favors larger entries. Its 1024 pointers name distinct virtual 2 MiB pages distributed across nearly 4 GiB but all refer to distinct offsets in one 8 KiB physical buffer. Only the metadata footprint changes between page sizes. The 64 KiB table occupies 256 KiB and the 2 MiB table 8 KiB. JSC had occasional outliers up to 10.85 ns per link even for the 2 MiB poison variant.

## Using an immediate as the guard

For a page of size P, let V be its virtual base, F its physical base and x the byte offset. The table contains the wrapped 32-bit value F - V - P for valid mappings and -V - P for invalid ones. The load first computes a wrapping i32.add of V + x and the table entry. It then adds P as the memory instruction's non-wrapping offset.

    valid F >= P     (F - P + x) + P = F + x
    invalid          (2^32 - P + x) + P = 2^32 + x

This requires physical frames at or above P. It avoids relying on a permanently unmapped top region. The alternative hole variant uses normal displacements and directs invalid pages into the top P bytes. It needs a hard physical RAM ceiling at or below 4 GiB minus P. The existing final 64 KiB hole alone would be too small for 2 MiB entries.

The fixture checks arithmetic at both ends of every unmapped interval without triggering an actual trap. Native x86-64 listings in node-bias21-ring.s, ion-bias21-ring.s and omg-bias21-ring.s show that each optimized compiler kept the 0x200000 displacement directly in the load. The shift, mask, dependent metadata load and data load remain, with no permission branch. Loop and engine interrupt checks still exist.

A Wasm bounds trap unwinds the invocation. This technique by itself cannot run a Linux fault handler, resume the original instruction, support repair by a signal handler, or handle COW. It also cannot detect loads that begin inside a valid physical frame but cross into an unrelated next virtual page. The probes only perform aligned i32 and single-byte reads. A real port must preserve address overflow rules, handle split accesses and keep read and write authorization distinct. A 2 MiB displacement requires a correspondingly contiguous physical extent for that virtual span.

## Reproduction

All files are under /home/me/lowland-mmu/engines/poison. Build and disassemble on CPUs 16–21. The run script pins each engine to P-core CPU 2. It uses Node 26.15.0, SpiderMonkey 140.16.0 forced to Ion, and WebKitGTK 2.54.3 JSC with synchronous compilation. The script uses saved shell paths in ../probe/tools. One 64 MiB shared WebAssembly.Memory serves all variants. Twenty warmup and eighty measured batches per variant run in deterministic shuffled order. Each batch verifies its final pointer or checksum.

    cd /home/me/lowland-mmu/engines/poison
    taskset -c 16-21 python3 build.py
    bash run
    taskset -c 16-21 python3 summarize.py
    taskset -c 16-21 python3 table.py
    source ../probe/tools
    taskset -c 16-21 python3 codegen.py

The 8 KiB and alias rings use 262,157 dependent reads per sample. The 16 MiB ring traverses 65,549 randomly ordered cache lines per sample. Raw and virtual chains occupy adjacent 32-bit fields in the same nodes. The unrolled i32 stream reads 8 MiB, and CRC32 reads 1 MiB plus its lookup table. The checksums were 4077550719 and 916734140 in every engine. This CRC accumulator is initialized to all ones and has no final complement. Raw arrays are in node.json, ion.json and omg.json. The build generates readable WAT and Wasm for each variant. The assembly collection performs no timings.
