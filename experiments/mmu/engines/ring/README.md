# Owner-local TLB collisions and branch behavior

**Use two differently indexed ways in the same 8 KiB if a compact TLB is required.** Direct indexing is the fast primary path. Only a miss there pays for the second index. This greatly reduces the risk that two hot addresses or a regular 64 MiB stride force a Linux PTE lookup on every operation. The design still has adverse address sets. The table below includes a deliberate counterexample.

## Layout and refill

The experiment follows the compact transformer prototype. Each entry packs a virtual page number in the low 16 bits and a displacement in the high 16 bits. Read and write slots are separate, with a stride of 8 bytes. The synthetic workload only uses the read half. All addresses and shifts are unsigned wasm32.

    vpn = va >>> 16
    first = vpn & 511
    second = ((vpn * 9) ^ (vpn >>> 9)) & 511
    primary = tlb + first * 8 + (write ? 4 : 0)
    victim = tlb + 4096 + second * 8 + (write ? 4 : 0)
    hit = ((entry << 16) ^ va) <=u 65536 - width
    physical = (entry & -65536) + va

Compute the second byte displacement as (((va >>> 16) * 72) ^ (va >>> 22)) & 4088. Shifting the input by only 13 before multiplying by 9 would let page-offset bits affect the index. A secondary hit returns in place. On a double miss, perform the real permission-checked atomic lookup. Move the old primary into the secondary slot selected by **its own tag**, then place the new result into the primary. The victim calculation is cheap because the old tag is already in the low half. As with any refill, obtain the old slot after returning from any operation that can change the generation. Never publish a failed or split translation.

The empty-state invariant matters. After zeroing, seed index zero in both read and write lanes of both ways with tag 1. Index zero is the only slot where tag zero would match. Tag 1 hashes elsewhere in both ways. Before demoting an old primary, check its low nine tag bits match the primary slot that held it. Otherwise a previously invalid zero sentinel would turn into a valid translation for page zero upon moving to the secondary. The code in skew9.wat implements this check.

## Dependent ring results

P50/P90 ns per dependent 32-bit read, Intel Core i9-12900KS E-core 18, 50 measured batches of 65,539 links after 20 warmup rounds, with deterministic shuffled variant order. Each sample clears and primes its cache before timing. One shared RAM, all virtual mappings nonidentity, resident and readable. The refill is a same-module helper that reads an aligned 32-bit Linux-style flat PTE with i32.atomic.load, checks 0x4d and caches the result. These measurements exclude actual page faults, generation changes, scheduler and polling costs. They are component results, separate from kernel or browser command timings.

| Pattern | Ion direct | Ion two-index | JSC OMG direct | JSC OMG two-index | Node direct | Node two-index |
|---|---:|---:|---:|---:|---:|---:|
| 16 contiguous pages | 3.34/3.39 | 3.33/3.37 | 3.55/3.60 | 3.31/3.35 | 3.31/3.35 | 3.32/3.36 |
| Two pages 64 MiB apart | 3.95/4.00 | 4.01/4.08 | 7.95/8.00 | 3.92/3.96 | 3.58/3.63 | 3.92/3.96 |
| 16 pages at 64 MiB stride | 8.15/8.47 | 4.65/4.69 | 10.96/11.05 | 4.47/4.52 | 7.17/7.41 | 4.46/4.52 |
| Four by four grid | 4.08/4.12 | 4.38/4.43 | 8.82/8.93 | 4.51/4.60 | 3.67/3.72 | 4.23/4.28 |
| Tailored grid with column step 57 | 4.08/4.10 | 5.08/5.11 | 8.80/8.96 | 10.18/10.26 | 3.67/3.71 | 5.01/5.05 |
| 256 pseudorandom pages | 9.10/9.25 | 7.17/7.29 | 10.17/10.31 | 6.66/6.76 | 9.04/9.15 | 7.15/7.32 |
| 8192 shuffled links over 128 pages | 6.22/6.31 | 6.09/6.18 | 6.52/6.61 | 5.90/6.00 | 6.34/6.38 | 6.07/6.15 |

The direct control uses 1024 indices. The proposed version is named skew9. A conventional two-way cache with the same index for both ways still misses on every access at 64 MiB × 16 pages. On JSC that costs 11.46 ns per link. One-way XOR folding fixes this pattern at 3.57 ns, but moves the cliff to stride 1025 pages at 11.12 ns. Multiplicative indexing adds cost to every hit and also has constructed conflicts. Two different indices avoid paying that cost on primary hits. The first four-by-four grid uses VPNs 4096 + 512 × row + column. The step-57 grid multiplies column by 57, deliberately making four primary slots compete for only four victim slots.

For this secondary index, each of the 128 possible VPNs with a fixed primary maps to a distinct victim. sweep.py evaluates non-wrapping rings over all positive integral strides that can alias the primary, starting at low, middle and high legal base pages. With eight warmup tours and eight measured tours, the maximum observed miss percentages were 0%, 0%, 0%, 31.25% and 37.5% for 16, 32, 64, 128 and 256 links respectively. sweep.c also checks 768 combinations of odd multipliers and shifts. The 9/9 combination tied the lowest worst-case rate within that fixed sweep. This is evidence about those rings, without a universal bound.

## Branch counters

perf stat on E-core 19 measured user-space cpu_atom events in two fresh shell processes per cell. The difference between runs of 256 and 24 batches, each with 131,075 links, reduces startup and tiering contamination. Very small negative estimates reflect startup noise. Other entries below are rounded. The select variant loads both candidates every time and uses select to choose one, with plain XOR folding on the victim.

| Engine / case | Policy | Cycles/link | Branches/link | Missed branches/1000 links |
|---|---|---:|---:|---:|
| JSC 64 MiB stride | Direct | 43.97 | 7.01 | 0.2 |
| JSC 64 MiB stride | Two-index | 17.92 | 3.88 | 0.2 |
| JSC shuffled | Direct | 25.94 | 3.22 | 49.6 |
| JSC shuffled | Two-index | 22.60 | 2.21 | 15.4 |
| JSC shuffled | Select | 28.14 | 3.01 | 0.2 |
| Ion 64 MiB stride | Direct | 33.05 | 9.00 | 0.2 |
| Ion 64 MiB stride | Two-index | 18.60 | 4.87 | 0.1 |
| Ion shuffled | Direct | 24.89 | 3.34 | 52.1 |
| Ion shuffled | Two-index | 23.55 | 3.19 | 49.8 |
| Ion shuffled | Select | 28.20 | 3.00 | ≈0 |

Predictable repeated refills still cost many cycles, especially with JSC's locked PTE load. Removing a branch can hurt when it adds an extra lookup on every hit. The shuffled sequence is a useful counterweight to the regular rings.

## Local reproduction

Uses the shells in ../probe/tools. The normal benchmark verifies the pointer reached after each batch. The separate check build adds Wasm miss counters and compares all policy/pattern cells over 64 warm and 64 measured tours to a JavaScript simulation. It does not add counter overhead to timings.

    cd /home/me/lowland-mmu/engines/ring
    taskset -c 16-23 python3 build.py
    taskset -c 16-23 node bench.js check
    bash compare
    source ../probe/tools
    taskset -c 16-23 python3 pmu-extended.py
    taskset -c 20 python3 sweep.py
    taskset -c 20 gcc -O3 -Wall -Werror sweep.c -o sweep
    taskset -c 20 ./sweep > sweep.txt

Raw results are ion.json, omg.json and node.json. Each cell has the sample array and simulated primary-hit, victim-hit and miss fractions where applicable. pmu-extended.json contains raw and subtracted hardware counters. The earlier exploratory data in initial/ used fewer policies. The regular stride sweep and generator are separate from the runtime. No production host or kernel file is modified here.
