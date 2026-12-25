# Holding input bytes and hit fraction fixed

08:53 UTC. The main gate uses 128-byte lines. If the excess cost of grep is primarily its per-record allocations and string operations, then on 512-byte and 4096-byte lines with the same 64 MiB total input, the overhead in milliseconds should fall. If the hot path is purely the per-character loop, it should remain nearly fixed. Use wc as a control for changes in per-character branching. A 64 KiB seed always has one match in 16 and the expected counts are adjusted in the fixture. Applet, libc, guest timer and transformer are unchanged. Reproduce from the workbench root with python3 models/lines/gen.py, models/lines/run and python3 models/lines/summary.py.
A Nix daemon build from a separate workload used CPUs 0–7 during the 08:53–08:55 exploratory run. The entire batch is quarantined in overlap/ and excluded from the reported comparisons.
The second Nix build stopped by 08:56 UTC. The two launches around the transition are also archived under overlap/opt2. The clean rerun fills those two slots last.

## Clean replay

Three fresh boots with ten measured launches after three warmups per cell. See results.json and the individual JSONs, including input hashes. The 128-byte figures are from the preceding gate and recheck on the same machines. Times are grep P50 / P90 / max ms.

| Line bytes | Stock | Simple | Inverted site with polls |
| --- | ---: | ---: | ---: |
| 128 | 274 / 280 / 310 | 827 / 839 / 862 | 742 / 752 / 809 |
| 512 | 194 / 198 / 215 | 502 / 514 / 644 | 390 / 397 / 401 |
| 4096 | 192 / 196 / 207 | 501 / 512 / 579 | 362 / 369 / 387 |

The ordinary excess over stock falls from 552 ms to 308–309 ms. For the site variant the excess falls from 468 to 196 to 171 ms. In contrast the same simple build of wc takes 321, 303 and 305 ms. That is consistent with both per-record and per-byte costs. The number of records, allocator sizes, newline pattern and distribution of match locations all change together. The measurements do not assign the full effect to any one of those causes. The site variant remains an experiment because of its empty-tag behavior on the reserved top page.
