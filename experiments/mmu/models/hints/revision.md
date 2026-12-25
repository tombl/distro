## Decision after the first performance gate

Keep the MMU on the experimental branch. **Keep NOMMU as the release baseline.** The latest runtime rewriter takes 2.34× stock time on BusyBox grep, 1.62× on wc and 1.57× on sort. The first gate was 3.02×, 2.03× and 1.80× respectively. The speedup uses ordinary Wasm and the same single-memory ABI. The guest software and compiler are unchanged between the MMU variants. No threshold was specified, but sustained costs of this size still miss the practical goal.

The current Linux, musl and host take the MMU path exclusively. BusyBox still uses its [forkless configuration](../distro/by-name/busybox/package.nix). The package names that option NOMMU. Ordinary fork through arbitrary Wasm callers remains unfinished. Deleting this package option would remove the existing spawn path prematurely.

### Two changes to the hit path

1. Use separate 32-bit virtual page tags and displacements. The primary bank holds read and write pairs for 256 slots. The 512-entry victim bank keeps the old packed representation. Both together still cost 8 KiB per task. The kernel export user_tlb_v2 prevents an old layout from being used by a new host. At 64 MiB spacing, a two-page dependent chain takes 3.59 ns per link compared with 4.96 without the victim bank. The 1,024-page chain regressed from 11.02 to 12.92 ns per link versus the original packed layout.
2. Mark each inline miss branch unlikely with the [standard custom section](https://github.com/WebAssembly/branch-hinting/blob/main/proposals/branch-hinting/Overview.md). It changes no Wasm instructions. BusyBox grows from 3,684,940 to 3,866,503 bytes. In the inspected V8 pointer loop the hit now falls directly into the next iteration. Previously it jumped over the slow path. The [regression test](../packages/kernel/tests/mmu.test.ts) checks that metadata points to the right rewritten instructions after remapping functions and adding locals.

Current [rewriter](../packages/kernel/src/mmu.ts) fast path for static offsets up to 4096 bytes. The chosen slot is independent of the allocation policy, physical frame and mapping type. An empty page-zero slot contains the tag for page one, which would have selected a different slot. Larger immediates first take a checked addition.

```text
slot = tlb + ((va >> 12) & 0xff0) + (write ? 8 : 0)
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

### Original 5 pm gate

The remainder records the original gate, including controls and limitations. The original source snapshot is available on the local lowland/mmu-gate branches. For the revised implementation use lowland/mmu.

