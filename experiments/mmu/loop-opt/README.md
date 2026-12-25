# Counted loops in unmarked Wasm

The local distro branch lowland/mmu at bb8782d07 analyzes the linked Wasm directly. There is no dependency on a symbol, a producer, an LLVM pass, a custom section or a marker. The direct and MMU binaries here are ordinary applets from the earlier comparison. The earlier compiler-marked variant is excluded.

The pass proves a single-decrement counter in a short integer loop. It accepts top and bottom tests, unsigned scalar reads, stable bases and a single +1 step after a base's last use. For each address it proves an upper bound from the instructions themselves. For instance, a masked value XOR an unsigned byte can stay within 255, so an index shifted by 2 with a four-byte load needs 1,024 bytes of table addressability. Arithmetic, count updates, stack effects and guest local values stay as the program specified.

Before a run the generated code checks actual Linux PTEs without taking faults. It limits the run to each advancing stream's page end, 4,096 iterations and one less than the remaining count. The ordinary transformed loop handles the final iteration, all failed checks and every unproved shape. A fixed lookup window may cross into a second unrelated frame. Only a straddling word is read in pieces. A poll ends each accelerated run, after which all translations must be recomputed. Calls, stores, atomics, trapping arithmetic, unknown bounds and nested control flow retain normal per-access checks.

## Whole commands

Node 26.15.0 / V8 14.6.202.34-node.58 on a Linux x86-64 i9-12900KS host, pinned to CPUs 4 and 6. One guest vCPU. Three rotated rounds of direct / ordinary / loops, three warmup and eleven measured samples per boot, 33 samples per row. Command timing includes spawn through wait with the executable already cached. The host checks each output. The checksum workloads read a resident 16 MiB log. The inflate command decompresses the same log. This is Linux under Node. No browser timings are implied.

| Command | Direct P50/P90 ms | MMU without pass | MMU with pass | Pass maximum | Pass P50 / direct |
|---|---:|---:|---:|---:|---:|
| true | 15.07 / 16.14 | 15.64 / 16.90 | 15.15 / 16.01 | 16.76 | 1.005× |
| cksum | 57.74 / 58.91 | 91.78 / 94.75 | 59.05 / 61.13 | 62.55 | 1.023× |
| crc32 | 54.32 / 56.36 | 88.88 / 90.55 | 55.97 / 57.59 | 61.06 | 1.030× |
| base64 | 20.00 / 21.17 | 21.53 / 22.95 | 20.74 / 22.08 | 23.62 | 1.037× |
| inflate | 49.41 / 50.79 | 89.03 / 89.76 | 54.90 / 56.82 | 57.32 | 1.111× |
| wc | 50.39 / 52.57 | 69.17 / 73.37 | 68.67 / 71.60 | 77.37 | 1.363× |

See results/final/summary.txt for exact values, including the other maxima, and results/final/*.json for individual times and SHA-256s. Direct uses the NOMMU kernel d3200c36 and matching direct ABI. The two MMU arms use identical kernel c8f92584, BusyBox f51d897f, timer 7350331e, initcpio ad4a0deb and 8 KiB two-bank TLB. The only switch is loop_spans. The compiled production transformer emitted byte-for-byte matching transformed modules with each setting. Enabling it changed 5,391,938 bytes to 5,393,176. Three loop sites in this binary qualified, including both checksum directions. The base64 and wc timings are controls. The effect on inflate includes its checksum step.

The independent alt screen uses the distro BusyBox 02f5cb61 with a top-tested loop. Two warmups and five measured samples. P50 before/after was 91.03/58.51 ms for cksum, 88.46/55.41 for crc32 and 91.44/58.41 for inflate. See results/alt*.json.

## Component checks

The synthetic layout harness exports function 490 **after** transformation for direct testing. It never selects optimization sites. It calls the real checksum function over noncontiguous frames with 131,103-byte inputs and conflicting stream/table addresses. It poisons one previous frame on poll three, checks zero trips and verifies nine placements including unaligned splits. This passed in Node, SpiderMonkey 140.16 and JavaScriptCore GTK 2.54.3 shells. See results/sm.log and results/jsc.log. These fixtures supply page tables directly.

In results/final-layout.txt the median time for sixteen checksums per batch over 41 batches changed from 10.337 to 3.641 ms with a single-frame table, 10.579 to 5.396 ms split halfway and 10.499 to 5.565 ms starting one byte before the page end. The split path has extra work, even when both pages are resident.

## Reproduce

Run from this directory. The compiled host snapshots use local dependencies in ../distro. build-final.sh reads the transformer at bb8782d07, creates both hosts and performs the Node component check. series.sh records alternate ordering by round, omits the three warmups and computes nearest-rank percentiles. The shell tests only verify behavior.

```sh
cd /home/me/lowland-mmu/loop-opt
./build-final.sh
TAG=repeat ./series.sh
taskset -c 4,6 node layout.mjs '{}'
source ../engines/probe/tools
taskset -c 16-23 "$SM" engines.js
taskset -c 16-23 "$JSC" --numberOfWasmCompilerThreads=1 engines.js
cd ../distro
taskset -c 16-23 node --test packages/kernel/tests/mmu{,_loop}.test.ts
```

For a new executable use transform_user_module(bytes, { inline: true, tlb: true }). The control adds loop_spans: false. Scripts and results in this directory outside the named final runs are exploratory.

`taskset -c 16-23 node differential.mjs` independently generates 54 plain Wasm reductions. It varies stream and table widths, address operand order, static offsets, split placements and trip counts including 1, 2, 4095, 4096 and 4097. Across the compact TLB, flat and two-level modes all 7,290 outputs matched direct execution. See results/differential.txt.
