# Where loop hoisting and guard sharing pay

**Keep one cheap loop pass for streaming loads. I would leave full-function SSA out of the default Lowland loader.** The most promising loop here was Rust ripgrep's scan of two words per eight-byte advance. The two bounded Clang optimizations have substantially less leverage. This is a local experiment alongside [the previous SSA comparison](../ssa/README.md). No distro, kernel, compiler, libc or application patch was made.

[Exact results](out/results.json) · [Warm timings and hardware counters](out/report.md) · [First-run and confirmation log index](logs/confirm) · [Differential tests](test.mjs)

## Decision

- **Streaming loads are worth targeting.** With identical cache publication settings, loop chunks reduced median whole-command ripgrep time by 5.3% on Node and 8.7% on Firefox. Both retired about 14% fewer instructions. Node P90 improved by only 1.1 ms and its slowest observation rose to 90.7 ms. This is evidence for a simple, bounded transform on hot scans. It does not establish the same gain across a mix of commands.
- **Budget about 0–2% for these extra Clang passes until there is stronger evidence.** After three warmups, cross-block sharing appeared to save 3.9% in time and 14.5% in instructions. With ten warmups, the four variants retired 12.85–12.89 billion instructions each. The median times were 979.5 ms control, 962.3 ms cross-block, 968.9 ms loop chunks and 1,005.4 ms cross-block with SSA. The best versus control difference was smaller than between-boot spread. One 1,259.5 ms chunk observation is retained. Engine tiering may explain the instruction changes. The measurements do not identify the tier responsible. The experiment covers one syntax check. Other compilation phases can have different bottlenecks.
- **Leave SSA available for analysis and research.** The cross-block emitter with full precomputed identities produced only a 0.0248 percentage point increase in potential Clang check savings, even before paying for SSA construction. The extra facts made no byte difference in the three other commands. Better reasons to revisit SSA would be safe mixed-stream/table guards in the codec or useful proofs across calls, with the invalidation protocol preserved. The data favor keeping a tiny local-value analysis now.

## What the prototype really does

All four paths use the same 64 KiB MMU Linux kernel, the same Wasm executables, the checked `rfields` host and the original compiled instruction stream as the output template. The control already shares one same-base translation in a short straight line. This is the **incremental** return from doing more. There is no NOMMU comparison here.

- [Loop chunks](strip.js) recognize up to two local-based load streams in a short, void, single-backedge loop. A local can be invariant or updated once by a small positive constant on every backedge. This version requires at least one moving stream. It accepts constant offsets, early exits and a limited set of nested void control. It declines stores, atomics, nested loops, arbitrary jumps, unsupported arithmetic and calls. It tests up to 32 iterations' address extents and read permissions without faulting. A failed probe performs one original iteration through precise helpers and retries. A zero-trip loop never probes its data. A fast iteration executes original loads in order and advances scratch physical pointers on the backedge. It debits the original poll budget each iteration. A due poll goes through the outer header and rechecks all translations. No SSA or profile input is used.
- [Cross-block guard sharing](cross.py) extends a checked region of at most 40 ops across void blocks, if/else and conditional exits. One stable base must cover the accesses. The guard attempts the union extent and rights without faulting. On failure the original actions run in order through checked helpers. Both copies have their external branch depths repaired. Other operations keep their original lowering.
- **Cross-block plus SSA** adds an identity test to that same emitter. The [analysis](stat/src/main.rs) lifts eligible bodies using the local WAFFLE fork, resolves aliases and records a bit when adjacent scalar operations have the same SSA address operand. The original hot code can use different Wasm locals for the same value. Unsupported bodies get ordinary checked lowering. Precomputing the bitset for each complete binary, keyed by SHA-256 here, gives this approach the benefit of free analysis in the warm measurements. It uses no profile counts or input-specific hot-site selection. The side files are local research artifacts. They must never be accepted as untrusted authorization to skip a check. A real loader must derive or verify the facts itself.
- The SSA experiment targets equal operands. It does not schedule arbitrary instructions, synthesize phis carrying checked physical bases, prove bounds for gather tables, or implement a general loop compiler. The outcome does not rule out those different optimizations.

## What actually ran

The [diagnostic rewriter](profile.py) attaches counters to every original scalar access and to each loop's entry and header. A separate private Wasm memory holds the counters **only in that diagnostic**. No diagnostic storage or extra memory is present in the timed modules. The profile is one run per program. Numbers below count dynamically executed scalar operations, excluding bulk, SIMD and atomics. [Raw counts](out/loops.json) and [hot loops](out/clang.leaf) are separate from the timing evidence.

| Single command | Scalar accesses | Inside loops | Repeated invariant or fixed-stride opportunities in small call-free loops | Within the implemented loop shapes |
|---|---:|---:|---:|---:|
| Clang syntax, SQLite preprocessed | 494,214,748 | 21.0% | 1.14% | 0.76% |
| Rust ripgrep, SQLite source | 7,670,841 | 72.2% | 32.24% | 39.45% |
| BusyBox gunzip, zlib source archive | 51,442,167 | 95.84% | 10.03% | 0.003% |
| SQLite recursive arithmetic query | 57,032,724 | 49.61% | 0.01% | 0.006% |

The last two columns answer different questions. [The SSA estimate](look.py) subtracts the loop entry count from each classified site's count, floored at zero. It conservatively excludes calls, very large and nested bodies, and requires a recognized SSA invariant or recurrence. It ignores splits, credit, misses and guard cost. This is a heuristic opportunity estimate. [The emitted-site count](coverage.mjs) includes first iterations and all matched bodies including those skipped by WAFFLE. It cannot guarantee a probe hit. The SSA pass covered 99.7% of Clang's observed scalar accesses, 98.35% of gunzip's, 81.55% of ripgrep's and 51.79% of SQLite's. The last especially limits inference.

The difference on gunzip is instructive. Its hot CRC loop mixes a linear input stream with a data-indexed table. The cheap whole-body fast path cannot cover that table. The high share of time in loops alone is a poor argument for adding an SSA backend.

[Cross-block dataflow estimates](reuse.py) intersect available virtual identities at structured control joins, discard facts at calls and loop entries, and look back up to 128 original operations. They assume perfect, free guard placement and profitable union extents. They are potential matches. The practical result is smaller. For Clang, projected onto [the regions actually emitted](out/coverage.json), the straight-line path saves 63,650,204 fast checks, the branch-aware path 71,104,451, and branch-aware plus SSA 71,227,175. A region saves the execution counts of its accesses after its first. Figures assume successful probes. **SSA adds 122,724, or 0.0248% of all scalar accesses.** It saves 669 additional static checks and 29,012 module bytes. The other three binaries have identical output hashes with and without the SSA facts in this pass.


## Measurements and replay

- Real Linux 7.1.5+ MMU, four virtual CPUs. The host scripts use hardware threads 0, 2, 4, 6 on an i9-12900KS, one timed process at once. Node 26.15.0 and Firefox 157.0 (Playwright). No Safari result.
- [Search](search) runs Rust ripgrep once per sample over eight hard links to the 9,282,866-byte SQLite source. This is 74,262,928 bytes scanned, with a shared file cache. It checks 28,367 matches on each path before and after the measured batch. [cached.py](cached.py) lowers the research host's shared compiled-image publication threshold from 4 to 2 MB, identically in both arms. Logs confirm a cold first load and subsequent hits. In the preliminary uncached run the host transformed the whole program every time, swamping the execution savings. The workload and image cache matter.
- [Syntax check](confirm-parse) runs Clang 22.1.8 on the 2.4 MB SQLite preprocessed source. It must exit successfully. The guest timer measures spawn through wait after three warmups in each Linux boot. The primary confirmation uses two boots per option, in forward and reverse order. The additional [sensitivity check](steady) measures six more commands per variant after ten warmups. Its observations stay separate. PMU counters cover whole batches and include the host, Workers, tiering and guest kernel. They are process totals with asynchronous guest markers. Load-bound and instruction-cache stall events can overlap. Each P90 is descriptive, especially for ten commands.
- The original loop experiment, `strip`, conservatively scheduled an extra tick on leaving a loop. A seven-tick remap test caught that difference. The final `chunk` variant charges the loop's bounded original tail on exit. [The tests](logs/cases) compare against the checked baseline on split/noncontiguous pages, early exits, skipped increments, hot and cold translations, COW, aliasing after a branch, repeated poll-triggered remaps and lengths spanning 32-iteration boundaries. An earlier cross-block timing run coincided with unrelated browser activity on the host. Only the later [confirmation](logs/confirm) and [longer warmup](logs/steady) enter the results. All other captures, including two Firefox setup errors before guest launch, remain in `logs`.
- This directory uses the existing local host and guest snapshots. A full replay takes exclusive use of the same benchmark cores and should be coordinated first. The [runner](run) skips completed log and stat pairs. Use a new output directory or archive the prior `logs` and `hist` before collecting a fresh set.

To verify the saved measurements without new timings, run

```sh
cd /home/me/lowland-mmu/compiler/loops
taskset -pc 16-23 $$
node test.mjs
python3 results.py
python3 chart.py
```

To build the diagnostic and repeat the comparison in the existing workspace, run

```sh
cd /home/me/lowland-mmu/compiler/loops
taskset -pc 16-23 $$
ulimit -s 49152
./profile-run
./extract
python3 look.py
python3 reuse.py
./make-facts
./confirm
./image steady
FS=steady ./run chunk:w1 rfields:w1 cross:w1 ssa:w1
node test.mjs >logs/cases
node coverage.mjs >logs/final-coverage 2>&1
python3 results.py
python3 chart.py
```

The native Rust analyzer includes the analysis-only WAFFLE changes from the previous workbench plus a source-position map for loop headers and block IDs. The optimized code in the execution measurements remains Wasm-to-Wasm, with no LLVM changes. The offline SSA side file only tests the extra information available to the emitter. This probe has no independent proof verifier and is unsuitable as a security boundary.

