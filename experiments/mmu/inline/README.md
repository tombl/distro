# Inline translation experiments

See ../candidate/README.md for the implementation landed at distro 5a14a457e. This directory is the earlier experimental version. Its self-contained mmu.ts includes static hints for the same unmodified MMU BusyBox used by ../candidate, and its bench harness uses the same kernel and fixtures. Median milliseconds from one warmup and three timed commands on Node 26.15, Intel i9-12900KS, one Lowland vCPU. These are screens only. Timing files with pt- or late hyb- overlapped a large host build. Use pt2- instead. Results include per-run ranges.

| File prefix in results | grep | wc | sort | gunzip | pipe |
|---|---:|---:|---:|---:|---:|
| solo-helper-0 | 1597.87 | 676.69 | 135.50 | 35.65 | 117.82 |
| solo-cold-0 | 1113.71 | 435.38 | 93.05 | 28.22 | 96.27 |
| solo-helper-1 | 1269.16 | 325.07 | 129.47 | 35.68 | 110.17 |
| solo-cold-1 | 962.25 | 336.50 | 90.36 | 28.36 | 93.67 |
| predict-cold-1 | 932.26 | 330.19 | 87.94 | 27.86 | 92.58 |
| predict-predict-1 | 1126.62 | 318.07 | 98.83 | 27.39 | 107.61 |
| predict-predictDelta-1 | 1165.54 | 322.61 | 106.98 | 27.41 | 108.76 |
| flex-span-1 | 947.56 | 332.15 | 82.26 | 27.59 | 91.72 |
| flex-spanBranch-1 | 853.49 | 314.07 | 78.30 | 26.23 | 88.59 |
| flex-spanBranchOffset-1 | 845.78 | 324.86 | 80.23 | 26.52 | 92.86 |
| flex-spanPackOffset-1 | 837.75 | 322.60 | 80.17 | 26.20 | 85.06 |
| pt2-base-spanBranchOffset-1 | 845.86 | 322.29 | 78.77 | 25.20 | 86.20 |
| profile-prof-spanBranchOffset-1 | 851.31 | 318.36 | 83.38 | 26.07 | 90.95 |
| profile-sites-spanBranchOffset-1 | 1080.88 | 318.30 | 86.38 | 29.27 | 104.07 |
| graph-g3-spanBranchOffset-1 | 853.55 | 325.62 | 98.69 | 34.72 | 85.98 |
| graph-g5-spanBranchOffset-1 | 850.67 | 326.00 | 80.64 | 29.67 | 86.42 |

The last numeric column of the file prefix records whether the early group probe is enabled. Cold puts the PTE probe inline and calls the old typed helper on misses. Predict and predictDelta validate a bank of 256 global frame or displacement predictions against the current PTE including rights. They cost more than they saved. Span extends grouping through br_if fallthrough. Branch uses separate conditional branches on rights and containment to avoid two materialized booleans. Offset preserves small memarg offsets on the hit path. Pack folds missing permissions into the upper bits of a single unsigned containment compare.

**Profiles.** ../access-profile/*.summary.json gives the 12 hottest functions per command across grep, wc, sort and gunzip. profile.py and the embedded POLICY=prof list inline only those 30 functions, yielding 1,535,977 bytes. POLICY=sites uses the 110 hottest unique sites from the top 30 per applet, yielding 1,451,652 bytes. Both are upper bounds trained on the same commands. Neither is used in production.

**Static controls.** statsgraph.py counts direct call sites per function on the matching symbolized binary. S(0,f) is that count. S(n,f) is S(0,f) plus the sum of S(n-1,g) over distinct direct callers g. g3 chooses S(3,f) ≥ 128, yielding 448 functions and 1,798,699 bytes. g5 selects S(2,f) ≥ 32 plus in-loop reads for 2,564,627 bytes. Neither sees runtime profiles. The extra graph preparation is offline and excluded from cold timings. See results/cold2.json for ten fresh processes per policy. Helpers, all-inline, prof and g3 had median total validation, transformation and synchronous module construction times of 69, 120, 84 and 87 ms. The all-inline encoding here was 4,521,098 bytes vs 1,308,710 for helpers.

**Other programs.** In results/others-*, helper to spanBranchOffset changed GNU grep one invocation from 125 to 139 ms, eight passes in one invocation from 695 to 640 ms, SQLite from 49.0 to 35.7 ms and SQLite with mapping from 45.4 to 33.5 ms. The GNU case pays a fresh transform each time.

**Reproduce** from this directory. The stored selection lists apply to the exact original BusyBox only. Other policies do not use them.

```sh
node build.mjs
MODEL=spanBranchOffset node --test mmu.test.ts
for mode in helper cold predict predictDelta span spanBranch spanBranchOffset spanPackOffset; do
  TAG=repeat ./run.sh "$mode" 1 true grep wc sort gunzip pipe
done
TAG=repeat ./commands.sh spanBranchOffset prof sites g3 g5
taskset -c 8,10,12,14 node cold.mjs helper spanBranchOffset spanBranchOffset:prof spanBranchOffset:g3 > results/cold-repeat.json
for mode in helper spanBranchOffset; do
  TIMER=../all-mmu-timer TAG=extra ./run.sh "$mode" 1 --sqlite ../mmu-sqlite3/bin/sqlite3 --grep ../grep-mmu/bin/grep gnu gnu8 sqlite mmap
done
```

PTE=plain is a timing control unsuitable for concurrent updates. POLL=0 disables cooperative preemption and safe shootdown. Use those only as timing controls on one vCPU.
