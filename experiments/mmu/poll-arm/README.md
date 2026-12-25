# Lowland poll placement

The isolated 8 KiB TLB host here is from the integration tree just after distro d5243510b. Run from this directory. The kernel SHA-256 is c8f9258492b3b1fd6cb9d99a82828a358c65bc63d31fddd088ccf3dc84c6b2dd. The scratch transformer includes rejected experiments. The clean coalescer is committed separately as 421687d70.

```sh
node build.mjs
MODEL=fuse node --test mmu.test.ts
TAG=repeat ./run.sh base 1 grep wc sort gunzip
TAG=repeat ./run.sh fuse 1 grep wc sort gunzip
```

BusyBox wc enters consecutive Wasm loops with local copies between them. For common ASCII input, it repeatedly enters more than one loop per character. MODEL=fuse (set via the positional argument to run.sh) shares one check across the sequence. At each due checkpoint, follow at most sixteen instructions. Defer to the next loop only if execution is guaranteed to reach it through blocks, nops, constants and local copies. Keep the outstanding count across each nested header. A branch, trap-capable instruction, memory operation or call terminates this lookahead. A chain of nested loops still polls.

One warmup and three recorded full guest commands per boot, Node v26.15 on an i9-12900KS. P50 milliseconds. The first two rows are from results/pulse32-base-1-4096.json and results/pulse0-fuse-1-4096.json. PULSE was explicitly unset in the first row despite the filename. Compare the independent results/fuse-{base,fuse}-1-4096.json pair for repeatability.

| Model | grep | wc | sort | gunzip |
|---|---:|---:|---:|---:|
| Original | 734.06 | 269.22 | 77.19 | 25.46 |
| Coalesced | 736.19 | 236.72 | 75.43 | 25.49 |
| Coalesced, local quota 8 | 810.78 | 208.68 | 83.64 | 26.89 |
| Coalesced, local quota 32 | 992.50 | 203.49 | 106.23 | 30.86 |

The quota experiments split the budget into a local loop counter and a correspondingly smaller shared counter. They help a tight loop, but more frequent actual polls and worse inlining on transition-heavy code left grep and sort slower. The clean patch only coalesces. The earlier MODEL=skip experiment deferred even without proof of a following loop, which changed exact poll placement and failed an existing test. Discard results/round2-* because of a simultaneous kernel build. The current distro tests include an additional regression for both the nested loop and a bounded 96-deep chain.
