### Browser measurements

Playwright on Linux x86-64. Actual Linux guest boots on the current kernel, with the same 30 observations and randomized file contents fixed across runs. The figures below are P50 / P90 / maximum ms for 64 MiB grep. These engines are the Playwright distributions, not measurements on a Mac or in branded Safari.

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

This is still a candidate. It passed the ten four-vCPU smoke tests, but a zeroed entry matches the reserved highest virtual page. With the current hard physical cap and zero displacement this traps on the outer Wasm guard. That can change Linux signal behavior. An explicit empty check is the straightforward correction. No candidate gets permission from an unchecked predicted address. No site version is in the main branch.

