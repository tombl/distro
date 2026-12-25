# Physical placement and displacement prediction on real Lowland MMU

This is read-only profiling of a private copy of the Node host. No allocator,
kernel, compiler or shared checkout changed. Treat the results as opportunity
bounds. Every host has expensive exit logging and sampling or counting hooks.
There are no speed measurements here. Ignore the stock timer's time fields.

## Findings

A fixed per-process physical displacement mostly predicts one hot page. It
doesn't characterize the address space as a whole. The compiled C stack,
static data and brk are adjacent around 8 MiB. Ordinary anonymous mmap starts
at 1 GiB. Even if a 256 MiB RAM envelope were entirely free, one wrapping
32-bit displacement could cover at most 62.0% of grep, 66.3% of sort and
50% of CRC scalar accesses at these virtual addresses. The actual 64 MiB
log fixture grew RAM to 239075328 bytes, shared across the whole machine.

One hot *instruction* often sees the same virtual page repeatedly. This is
especially useful when two interleaved streams repeatedly hit different
pages. In the CRC loop, a lookup table and input buffer alternate. A shared
rolling tag misses almost every time. Separate per-site page tags match
99.78% even when discarded at every guest call or kernel entry. In wc, the
getc loop crosses a guest call on every byte and this strategy loses its
opportunity entirely. This difference matters when choosing between mutable
instance state and per-activation locals. A high match rate alone does not
establish that a tag comparison will beat the current TLB.

### Exact dynamic count

One separate real Linux/Node boot per instrumentation mode. Scalar probes
count successful first-page read or write permission checks. Slow counts
cover first-page misses or insufficient permissions, excluded from the
rates. Calls to the profiler are present at every ordinary scalar memory
instruction. The first six commands together recorded 1,114,289,483
eligible accesses with 354 misses. Scalar counts exclude atomics, SIMD,
bulk instructions, kernel copies and host activity. Gap crossings and
permission revocation still need the normal fast-path checks in a real
implementation. The counts describe reuse, not valid translation leases.

| Command | Scalar probes | Slow | One delta | One VPN | Per-site first VPN | Last VPN | Across kernel entries discarded | Across guest calls also discarded | One rolling tag | 64 tags |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| grep | 756,951,118 | 4 | 61.97% | 61.97% | 98.64% | 99.73% | 95.68% | 12.14% | 57.94% | 12.28% |
| wc | 270,140,972 | 4 | 99.83% | 99.83% | 100.00% | 100.00% | 99.20% | 0.00% | 74.87% | 0.00% |
| sort | 48,692,967 | 89 | 27.65% | 23.32% | 72.11% | 90.83% | 89.38% | 5.28% | 47.46% | 5.28% |
| gunzip | 10,684,846 | 8 | 84.38% | 84.38% | 89.80% | 99.99% | 99.49% | 21.59% | 59.92% | 25.86% |
| sqlite | 14,046,294 | 64 | 82.09% | 82.09% | 88.68% | 99.63% | 91.16% | 1.51% | 75.38% | 8.12% |
| mmap | 13,773,286 | 185 | 83.72% | 83.72% | 90.30% | 99.93% | 97.51% | 1.53% | 75.48% | 8.19% |
| cksum | 33,588,600 | 4 | 50.00% | 50.00% | 100.00% | 100.00% | 99.78% | 99.78% | 0.00% | 99.78% |
| crc32 | 33,588,566 | 4 | 50.00% | 50.00% | 100.00% | 100.00% | 99.78% | 99.78% | 0.00% | 99.78% |
| base64 | 4,761,749 | 4 | 68.19% | 68.19% | 92.56% | 99.99% | 98.45% | 98.45% | 37.00% | 98.45% |

- The first six are the shipped BusyBox and SQLite using the distro harness,
  including its resident 64 MiB log, 1 MiB sort/decompression fixture, and
  65536-row database query. The last three use the plain access executable
  and timer from the separate unmodified BusyBox build, with 16 MiB logs or
  1 MiB shuffled data. Every command's output was verified by the timer.
- The one-delta and one-VPN columns use hindsight, picking the best constant
  over each process. The next columns consider each original scalar site
  independently. First means that site's first eligible VPN. Last means
  that site's last eligible VPN. The first visit always misses.
- Kernel boundaries conservatively clear the per-site state at every
  syscall, fault and poll callback. The next mode additionally clears the
  state at each guest call and its normal return. One rolling tag compares
  adjacent eligible addresses within that interval. The last column indexes
  64 simulated VPN tags by the low six bits of the scalar instruction site
  number within the same interval. Collisions can either help or hurt
  because different sites can access the same page. No simulation here
  permits access, changes mappings or bypasses an actual page-table check.
- No assumption about page reuse can replace normal translation rights.
  Last-page prediction across guest calls is an upper bound. An implemented
  version must make stale state impossible after callbacks, cross-task
  revocation, context switches and generation changes.

### Placement by mapping

The following are per-column medians over three fresh boots each, first with
the distro executables and then with page-aligned private file-backed image
extents. A pair means one observed virtual and physical page pair over the
process lifetime. Reuse of a VPN for another frame counts as another pair.
The displacement is PFN minus VPN in units of 64 KiB modulo 65536.
Max is the count of pairs with the most frequent displacement and run is
the longest contiguous observed virtual and physical sequence. Counts
aggregate mapping lifetimes, so a run that spans reuse need not be resident
simultaneously. Data covers the image after the 8 MiB stack reservation.
Anon includes anonymous mmap allocations and excludes brk. The last column
gives the theoretical 256 MiB upper bound ignoring occupied RAM and holes.

```
main.jsonl # pairs displacements max run | image n d max run | anon n d max run | <=256MiB envelope
grep      12    8    4    4    7    4    4    4    1    1    1    1  62.0%
wc        12   11    2    2    7    6    2    2    1    1    1    1  99.8%
sort      68   32    6    4    7    4    4    4   57   24    6    2  66.3%
gunzip    14   14    1    1    7    7    1    1    3    3    1    1  97.4%
sqlite    50   38    3    3    8    7    2    2   39   29    3    3  95.0%
mmap     192   46   43   22    8    6    2    2    4    4    1    1  95.2%
packed.jsonl # pairs displacements max run | image n d max run | anon n d max run | <=256MiB envelope
grep       9    8    2    2    4    3    2    2    1    1    1    1  62.0%
wc         9    7    2    2    4    3    2    2    1    1    1    1  99.8%
sort      65   38    7    2    4    3    2    2   57   31    7    2  66.4%
gunzip    11   10    2    2    4    3    2    2    3    3    1    1  97.4%
sqlite    46   36    4    3    5    3    3    3   38   30    4    2  94.9%
mmap     189   43   38   20    5    3    3    3    4    3    2    2  95.2%
```

The SQLite mmap query used an 11,587,584 byte read-only shared database
mapping. Its 177 observed pairs contained 33 displacements, max 43 and
longest run 22. In the packed-executable arm the same file mapping had 34
displacements, max 38 and run 20. Only 5.7% of scalar references in the
query touched these database pages. One anonymous page explained most of
the 83.7% top displacement share. In contrast the BusyBox sort processes
reused the same virtual pages for distinct physical frames. Training one
displacement on the first 4096 sampled operations covered only 8.8% of
the subsequent samples. The best choice in hindsight covered about 28%.

Page table snapshots just before mapping changes and exit supplement random
sampling. Sampling uses independently varied gaps of 1 to 256 scalar accesses.
The pre-mapping and exit snapshots cannot catch every transient translation.
Region labels come from observed mmap, mremap, brk and munmap requests plus
the loader layout. They describe mapping generations, not Linux's final
vm_area_struct boundaries after merging or splitting. The full per-mapping
records are in main.jsonl.details and packed.jsonl.details. Probe order and
the extra checks can change physical frame placement. These observations
are about this workload and kernel configuration only.

### Linux-native feasibility

1. Layout can be improved without changing generic VM code. The current
   arch/wasm/include/asm/processor.h uses TASK_UNMAPPED_BASE 0x40000000.
   Linux mm/util.c arch_pick_mmap_layout initializes mm->mmap_base and
   mm/mmap.c generic_get_unmapped_area uses it as the lower limit. A
   smaller arch base, or an arch-selected hint near the process image
   after allowing room for brk, can put hot virtual ranges inside one RAM
   envelope. Keep normal MAP_FIXED, explicit address hints, guard gaps,
   address-space limits and ordinary fallback placement. The high Linux
   argument stack differs from the low compiler stack. The former is cold.
2. This does not constrain physical allocation. The arch_alloc_page hook
   in arch/wasm/mm/page.c materializes a page the buddy already chose.
   No placement choice is left there. Anonymous zero pages, lazy faults
   and private COW writes can all yield unrelated frames. MAP_POPULATE
   cannot guarantee a displacement. Linux mm/memory.c alloc_anon_folio
   has a native multi-size THP route for suitable aligned anonymous
   VMAs on supporting architectures. This wasm build has no THP support.
   Supporting smaller orders via PTE-mapped folios is a possible follow-up
   if useful, after accounting for memory waste, fault order, write
   protection, splitting, reclaim and the architecture's actual hooks.
   A whole PMD here spans 1 GiB. Even smaller folios only promise
   within-folio continuity. They cannot enforce one base across VMAs.
3. File mappings take their PFNs from the Linux page cache. In one
   packed-image boot, BusyBox clean VPNs 128–130 shared PFNs 346–348
   between applets. VPN 134 first wrote distinct private frames, including
   PFNs 2019 in grep and 2040 in gunzip. The general solution must keep
   those mappings coherent. The existing private file loader already uses
   vm_mmap with MAP_PRIVATE. Let normal Linux COW (including wp_page_copy
   for write-protected leaves) choose replacements. Preserving a physical
   base at the expense of page-cache sharing or copying before first write
   defeats the purpose. Adjacent file pages may themselves be fragmented.
4. Prefer ordinary page-table/TLB lookup with conservative span reuse in
   call-free loops. A per-process displacement can at most be a validated
   prediction. If testing one, compare against an ordinary single-VPN
   predictor and a small set of hot page tags. Always recheck presence,
   user permissions, dirty/young requirements, page boundaries and
   invalidation. No special allocator or mandatory VA range is warranted
   by the present data.

## Reproduce in this scratch directory

The three host copies package an identical kernel SHA-256
`6c8c69c476c1318b57a78e31d5df875eab069866abc1632b2b79810240eac799`.
The copied transformer disables field grouping and specialized scan
substitutions to observe the original scalar references. All programs
are still translated against Linux's actual sparse page tables. The
instrumentation is diagnostic and uses extra imports. For a new run,
pick fresh output prefixes. The runners refuse to overwrite old traces.
All guest runs pin to CPUs 16–21. Run one command at a time.

```sh
./run-distro fresh --boots 3
./run-packed freshpacked --boots 3
./run-exact freshcounts --boots 1
./run-scoped freshcalls --boots 1
./run-crc freshcrc
python3 report.py fresh.jsonl freshpacked.jsonl
python3 dispersion.py fresh.jsonl freshpacked.jsonl
python3 sites.py fresh.jsonl freshpacked.jsonl
python3 exact.py freshcounts.jsonl freshcalls.jsonl
python3 summary.py freshcounts freshcalls freshcrc
```

The original main and packed traces predate per-site sampling. The current
sampler adds site counters, guest-fault PFN transitions and permission
checks, as used for sites.jsonl and psites.jsonl. All sampled variants
exclude missing pages. Exact counters use their own callback replacing
the sampler in the exact and scoped packages. The default summary.py
reads the original exact traces. Inspect instrument.py, profile.mjs,
sampler.wat, exact.mjs and scoped.py for the changes. No changes to any
Git working tree are needed.
