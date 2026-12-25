# Optional inlining for Lowland user modules

The source snapshot in this directory is the transformer from distro commit `5a14a457e`. The isolated copy of the original flat Linux host lets us compare encodings with one kernel, host, compiler, BusyBox, timer and verification harness. It does not follow later changes in the shared integration tree. The only option the local host adapter adds is `inline: process.env.MODEL === "inline"`. Both modes use Linux PTEs, the same grouping at function entry, the same poll budget, the same inherited compiled-module cache and the same binary.

## Run

Use Node 26.15.0 (V8 14.6.202.34-node.58) from this directory. In the distro tree the equivalent switch is `transform_user_module(bytes, { flat: true, inline: true })` at image preparation. The committed default favors smaller code.

```sh
cd /home/me/lowland-mmu/candidate
node build.mjs
for mode in helper inline; do
  TAG=repeat ./run.sh "$mode" 1 true grep wc sort gunzip pipe
done
taskset -c 8,10,12,14 node cold.mjs helper inline > results/cold-repeat.json
for test in mmap mmu-remap mmu-signal; do
  MODEL=inline taskset -c 8,10,12,14 ./smoke "$test" 4
done
cd ../distro
node --test packages/kernel/tests/mmu.test.ts
pnpm --filter=@lowland/kernel check
```

`run.sh` defaults to one boot, one warmup and three timed samples per command on one vCPU. To collect tails, set `BOOTS=3 WARMUP=3 SAMPLES=10` in the environment and alternate order. The positional 1 in this snapshot documents that field groups are on. Keep it fixed. `cold.mjs` alternates policy order across ten fresh, independent Node processes per policy. It measures validation, transformation and synchronous module construction, leaving instantiation, lazy compilation and execution out. These experiments use one Intel i9-12900KS Linux host with normal background activity. The results files include input hashes and command measurements.

## Initial screen

Median milliseconds from `results/screen-*.json`, using the normal BusyBox binary re-linked for MMU. No applet rewrites or marked libc intrinsics. The three-sample maximum cannot estimate a tail reliably.

| Command | Helpers | Inline |
|---|---:|---:|
| true | 13.84 | 14.02 |
| grep 64 MiB | 1239.77 | 880.41 |
| wc 64 MiB | 314.34 | 324.82 |
| sort | 129.29 | 78.47 |
| gunzip | 35.45 | 25.31 |
| pipe | 109.09 | 89.61 |

Both policies already group the first three FILE field accesses of getc_unlocked. It accounts for 99.3% of wc's dynamic accesses, which leaves little to win by inlining the final byte load. See ../access-profile/toplines.txt. The extra code pays most on other loops, where V8 is unable to inline all the checked helpers.

| Cold process measurement | Helpers | Inline |
|---|---:|---:|
| Bytes, input 1,248,459 | 1,309,343 | 4,533,707 |
| Transform ms P50 / P90 | 57.57 / 59.73 | 87.13 / 92.50 |
| Validate + transform + construct ms P50 / P90 | 61.17 / 64.09 | 93.41 / 97.65 |

`results/cold.json` has all samples. The four-vCPU Linux guest smoke logs in results record RESULT=0 for mmap, mmu-remap and mmu-signal. The two new field-group tests, including a poll that remaps between loads, and the SIMD comparison are separate component tests.

## How the checked path works

`probe(w, va, pte, extent, mask)` emits a fallthrough hit producing a physical address, or a branch to the end of the enclosing block with no value. It may only inspect state. Each failed check uses the original typed helper with the original operands, so an unaligned split, COW or protection failure takes the same slow path. Small offsets stay on the instruction when base and access share one page. Large ones use an explicit checked addition before the probe. Atomic guest operations retain their dedicated helpers.

Inside a function the rewriter recognizes several accesses to fields of one unchanged local pointer on a fallthrough path. The initial check may have stricter permissions or cover more bytes than this execution actually needs. If the check fails, zero serves as a sentinel for the entire group. Each operation then goes through its own helper when reached. A skipped write never triggers a fault. The proof ends at a call, possible poll, unrelated access, change to the base or control join. No physical pointer is reused after a slow call.

The earlier variants and hot-function selection controls are indexed in ../inline/README.md. Those numbers describe the earlier experimental encoding.
