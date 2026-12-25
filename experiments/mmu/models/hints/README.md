# Cold TLB branches

The new default in distro 4e4eeafb4. The previous 8 KiB [split layout](../split/README.md) is unchanged including the refill policy, permission checks, progress checkpoints and the shared countdown. No offline annotation or layout information is required. The rewriter emits one [metadata.code.branch_hint](https://github.com/WebAssembly/branch-hinting/blob/main/proposals/branch-hinting/Overview.md) custom section before the code section. Each hint describes a newly emitted branch at its final function index and final byte offset, measured from the start of the rewritten locals vector. Other engines can ignore it. Treat the input metadata as untrusted and rebuild the section.

The local snapshots for [V8](../../engines/v8/turboshaft-graph-interface.cc#L9198), [SpiderMonkey](../../engines/sm/WasmIonCompile.cpp#L6248) and [JSC](../../engines/jsc/WasmOMGIRGenerator.cpp#L5565) all read the hint at the conditional branch. The loaded engine versions may differ. The x86-64 V8 [control](v2.asm) and [unlikely](hint.asm) assemblies for an identical transformed pointer loop explain the motivation. In the control a taken unconditional JMP skips a nearby slow block after every hit. With the hint the next iteration follows immediately after the hit. With the [opposite hint](likely.asm), TurboFan instead moves hot work out of line.

## Matched node runs

Run models/hints/gate then python3 models/hints/summary.py. Three boots per case, three warmups then ten measurements each. P50 / P90 / max ms, raw files in this directory. The control and hinted module use the same Linux binary. The extra comparison precharges four loop ticks per activation, see [progress](../progress/README.md).

| BusyBox | Separate tag, no hints | Separate tag, miss unlikely | Also precharge four loop ticks |
| --- | ---: | ---: | ---: |
| true | 13.71 / 14.63 / 16.41 | 13.91 / 14.45 / 14.87 | 14.04 / 14.87 / 15.83 |
| grep | 752.72 / 762.77 / 798.23 | 642.08 / 651.75 / 662.63 | 651.92 / 659.76 / 691.86 |
| wc | 303.31 / 308.69 / 326.85 | 257.68 / 262.26 / 265.00 | 248.22 / 253.59 / 321.51 |
| sort | 74.81 / 77.11 / 94.08 | 69.38 / 71.07 / 72.72 | 70.24 / 72.19 / 73.32 |
| gunzip | 24.84 / 26.71 / 34.55 | 24.25 / 25.25 / 27.99 | 24.82 / 25.58 / 25.93 |
| pipe | 79.44 / 85.15 / 89.99 | 73.12 / 75.90 / 83.69 | 73.59 / 78.76 / 89.11 |

BusyBox bytes after transformation grew from 3,684,940 to 3,866,503. The [source produces identical bytes](check.log) to the experiment on the five test modules. v3 holds the TypeScript build plus kernel 7ccb4df345e1 with consolidated C prototypes. [Host suite](tests.log) and [four-vCPU guests](v3-guests.log) pass.

## PMU

Use models/spec/perf MODEL grep GROUP with v2, hint and likely as models. The likely case is a deliberately reversed control. Use top and stall as groups, plus front for the first two. Then python3 models/spec/summary.py v2 hint likely and python3 models/spec/front.py. FIFO-gated, four warm launches measured independently in each event group. Observed slots and cycles are different denominators.

| Metric | Default | Unlikely miss | Likely miss |
| --- | ---: | ---: | ---: |
| Instructions per byte | 253.8 | 225.4 | 281.4 |
| Cycles per byte | 59.2 | 50.1 | 72.7 |
| Branches per byte | 46.4 | 36.6 | 46.6 |
| Branch misses, % | 0.083 | 0.110 | 0.086 |
| Front end bound, % slots | 28.73 | 20.01 | 30.43 |
| Bound on loads, % cycles | 6.30 | 5.06 | 5.17 |

The miss fraction actually rose and misses per byte were similar. Gains align with lower instruction and branch count and improved instruction delivery. L1 instruction-cache data stalls moved from 1.97 to 1.19% of cycles and iTLB walk-active cycles from 0.13 to 0.16%. The evidence supports a layout effect beyond I-cache misses. It cannot attribute every cycle to a specific branch.

The original chart reuses the 5 pm stock and simple measurements for orientation. [Second browser comparison](../browser2/gate) uses ship, v2 and hint in separate rotated boots under the same Playwright setup. The driver skips completed runs. Choose a fresh output directory when rerunning.

## Check the code of the applet itself

The [instruction census](../../access-profile/README.md) places getc_unlocked at input function 3245. Two imported functions shift its number to 3247. Run models/hints/dump to eagerly optimize the actual module with Node's --no-liftoff --no-wasm-lazy-compilation --print-wasm-code-function-index=3247. This isolates one function without live tiering feedback. Timing runs still use default engine flags.

In [the unhinted output](v2-getc.asm) the normal path jumps from +0x67 to +0x2f0, from +0x315 to +0x3c7 and from +0x3f6 to +0x415. The final byte load is at +0x441. In [the hinted output](v3-getc.asm) the entire path from +0x19 through the return at +0xd1 falls through when the input buffer has another character. The actual instruction area grew slightly from 1376 to 1384 bytes. TurboFan reuses the FILE pointer's slot index across two reads and a store. All three still fetch their tag and displacement. Reading the character uses a second index. This distinguishes layout improvement from shrinking machine code or eliminating checks.
