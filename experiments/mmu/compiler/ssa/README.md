# Lowland — keep the original WebAssembly as the output template

**Recommendation** — Use the existing checked emitter for the common case. Decode once, follow the values relevant to addresses and attach edits to original operator offsets. Add SSA for specific joins and loops when it changes a placement decision. Keep WAFFLE as a reference implementation for those analyses. I would own this small amount of analysis and reuse established Wasm decoding, validation and encoding libraries.

There are two independent decisions. SSA is a way to answer questions about values across branches. Regenerating structured code, stack expressions and locals from a general control-flow graph is a separate job. A load-time MMU can use the first capability without taking on the second. For an unchanged module, a plain binary round trip with `wasm-encoder` produced an exact copy of this Clang executable.

This directory contains two working planners, the fork patches, an independent byte counter, the emitted-code tests and results. It is a local workbench, outside the Lowland repositories. No changes to the `lowland/mmu` branches. [Raw and derived results](results.json) · [Comparison](comparison.html) · [Existing MMU design](../../distro/docs/mmu.md) · [Prior region results](../regions/README.md)

## What did SSA buy in a working transform?

I held the checked emitter and the allowed region shape fixed. It can share one read or write probe across scalar accesses with the same base in a straight line of up to 40 instructions. Three versions took the original Clang binary as input.

| Analysis feeding the same emitter | Static checks saved | Transformed bytes | Cold load median | First hello.c median (range) |
|---|---:|---:|---:|---:|
| Existing direct scan of the original code | 746,081 | 263,299,868 | 2.795 s | 3.410 s (3.372–3.417) |
| Separate straight-line value tracking | 746,469 | 263,282,222 | 3.269 s | 3.883 s (3.882–3.887) |
| Separate WAFFLE SSA analysis | 746,546 | 263,278,659 | 8.557 s | 9.207 s (9.107–9.212) |

**All nine boots passed.** In each run the Linux guest executed the original BusyBox and Clang via this transform, compiled `hello.c` and produced the same 541-byte `hello.o` with SHA-256 `7ccaeb7542157689825599e66c94c8994fa6cf2e6c92d0ebdb8fac0f768a38b8`. Three cold boots per arm, rotated order, one Node process at a time, Node 26.15.0, four guest CPUs pinned as a group to 0,2,4,6 on the workstation, Linux 7.1.5+ MMU. The guest [timer](../time.c) measures spawn through wait for `clang -O2 -c hello.c`. The [loader interval](../../models/rfields/dist/worker.js#L141) includes image preparation, transform, engine compilation and cache publication inside that time. OS boot time is outside it. No warm-performance, P90, Firefox or Safari claim.

Here `direct` means the existing **checked** single-base `rfields` scanner. Every arm still translates arbitrary guest pages. This is a comparison of load-time strategies on an experimental emitter. The default branch and NOMMU sit outside this comparison.

- The [small planner](plan/src/lib.rs) gives each new value a number and follows copies through the operand stack and Wasm locals. It discards facts at a barrier. The SSA variant uses the same scan for positions, comparison and fallback. It additionally expands one eligible function at a time, resolves SSA aliases and projects the answer onto original byte offsets. The analyzers compile to self-contained Wasm of 184,280 and 587,207 bytes. Native and Wasm returned identical offset lists on the four larger commands.
- Of 3,904,314 scalar sites in Clang, the cheap scan found 1,095,210 adjacent pairs with the same virtual base. SSA found 1,116,768. The extra 21,558 candidates bought only **77 net additional static checks removed** and **3,563 fewer bytes** after region selection. The other three emitted executables, BusyBox, SQLite and Rust ripgrep, each had identical hashes across all three arms. The cheap separate pass itself saved only 388 checks over the existing direct scan.
- Count saved checks as scalar sites covered minus the number of guards on the fast path. Candidate pairs overlap. Most cannot be used at a legal guard placement. These are static counts, without execution weights. The experiment deliberately denies SSA the freedom to move guards across loops or joins. It says very little about how valuable those placements could be.
- The extra 5.32 s between cold-command medians is the cost of this prototype. It runs both scans, copies the module into temporary tool memory, then hands a list to JS. A purpose-built implementation could reduce that cost. With no OS running, the isolated Node transforms took 2.804 / 3.378 / 8.743 s, one observation each. [Raw checks](logs/splice-checks) and [native plan comparison](logs/runplan).

**The instrumentation itself still expands 64.64 MB to 263.3 MB.** Retaining the original code avoids additional reconstruction costs. It does not remove the bytes needed for checked accesses, polling and duplicated slow paths in this emitter.

## What I would build

1. **Reuse the reader.** Validate the original byte stream and enforce the Lowland feature and import policy before editing. [wasmparser](https://docs.rs/wasmparser/0.263.0/wasmparser/struct.FuncValidator.html) already knows stack types, control frames, instruction boundaries and features. Preserve input offsets even when handling dead code. Keep [wasm-encoder](https://docs.rs/wasm-encoder/0.263.0/wasm_encoder/reencode/trait.Reencode.html) for new instructions, modified sections and index fixups.
2. **Make cheap analysis part of the existing scan.** Track stack values, versions of locals and address facts within a basic block. A copy can retain its value number. A fresh load gets a new number. Stop at unsupported operations and forget facts at control transfers. A failed optimization still goes through ordinary checked lowering. An unhandled memory operation rejects the module.
3. **Build sparse SSA on demand.** Keep original structured labels and operators. Create definitions for address-producing values, block results, loop parameters and reached local writes. At a join, collapse identical incoming values after resolving aliases. For a loop, leave the backedge incomplete until the body is read, then solve the relevant values to a fixed point. Budget by function, including edge count and temporary bytes. Skip functions with no candidate that would use a cross-block fact. An unresolved cycle, exceptional entry or resource limit loses the optimization.
4. **Keep addresses separate from permissions.** If two arms both set `q = p`, SSA can prove equality in the continuation. If one arm calls a remapping function, the continuation still needs a fresh probe. For a loop where `p` is invariant, try a nonfaulting probe only on entry into the work or at a poll boundary, with an exact scalar path when it fails. Respect zero trips, trap and fault order, the nonwrapping memory immediate, page splits, COW, dirty state and the current invalidation protocol. Never let a cached physical pointer survive an event that can revoke it. A virtual value can survive. A read proof cannot authorize a store.
5. **Write a new byte stream from the original.** Walk edits in original offset order. Copy unchanged runs of instructions, preserve original local numbers by appending scratch locals, and retain the original stack order. Recompute instruction immediates affected by new imports or scopes, including function references, branch depths and exception targets. Repair the lengths of bodies and sections. Preserve or relocate metadata with known semantics and handle stale debug mappings explicitly. Splicing permits the edited output to grow or shrink. A transformation that needs genuinely different control flow can rebuild a bounded structured region at its original entry and exit stack signatures.
6. **Distrust advice crossing a boundary.** This experiment runs both analysis and emission locally and does not have an independent verifier. An incorrect equality can direct memory to the wrong frame even in a module that validates. Derive facts inside the trusted loader or recheck them there. Revalidate output and cover every memory operation. Cache the result by original content, target features, transform revision, page geometry, poll policy and loader ABI. No VA, frame number, process identity or current permissions go into the cached binary.

The key design choice is to let the emitter say exactly what it can exploit. General-purpose construction of a parallel SSA program per function pays for many facts that the emitter will throw away. A useful case for a broader IR would be a demonstrated win from cross-block guard motion or loop versioning with compact exits. Compare dynamic checks, instructions, front-end stalls, warm command time, cold compile time and code growth before promoting that path.

## Why WAFFLE grows more than Binaryen

No MMU instructions were inserted for the following size measurements. These are complete binaries, in decimal MB. The [byte counter](tools/src/bin/bytes.rs) reads each emitted operator independently and accounts for every byte including section framing. The [raw counts](data/clang.counts) include local declarations separately from local operations.

| Clang path | Output MB | Local get/set/tee MB | Control MB | Block-argument transfers |
|---|---:|---:|---:|---:|
| Input and plain wasm-encoder | 64.64 | 20.46 | 6.38 | — |
| Binaryen 133 `--ssa` | 72.12 | 27.92 | 6.38 | — |
| WAFFLE, no optimization | 155.86 | 101.94 | 14.39 | 17,714,935 |
| Suppress same-slot transfers alone | 148.29 | 94.38 | 14.39 | 17,714,935 considered |
| Resolve incoming aliases during SSA construction alone | 103.81 | 50.23 | 14.39 | 5,026,194 |
| Merge blocks alone | 155.68 | 101.77 | 14.39 | 17,670,862 |
| Merge and remove redundant block parameters | 89.96 | 36.60 | 14.39 | 1,719,278 |
| WAFFLE default optimizer after merge fix | 89.96 | 36.60 | 14.39 | 1,719,278 |
| Same with same-slot copies suppressed | 88.19 | 34.83 | 14.39 | 1,719,278 considered |

[Binaryen SSAify](https://github.com/WebAssembly/binaryen/blob/a416df179a054e361d64f930a41969a4ce5a9f35/src/passes/SSAify.cpp#L17-L40) works in the existing structured tree, renaming locals and using assignments to merge locals at joins. The [WAFFLE frontend](https://github.com/bytecodealliance/waffle/blob/dad4f9cb1e05014c8e49648bc45e071aad54dca3/src/frontend.rs#L921-L989) builds a graph with block parameters. Its [backend](https://github.com/bytecodealliance/waffle/blob/dad4f9cb1e05014c8e49648bc45e071aad54dca3/src/backend/mod.rs#L208-L241) reconstructs structured control and transfers live values to the target block's locals. Comparing those defaults confounds the IR with how much cleanup each path does.

**The biggest avoidable cost is redundant block parameters.** The [tiny example](inputs/join.wat) stores one of two values through `p` and reads through `p` after the join. Neither arm reassigns `p`. Distinct SSA placeholders for `p` cause the unoptimized backend to emit a `local.get p / local.set tmp` on both paths. [Resolving aliases first](resolve-inputs.patch) removes both copies. That one change alone saves 52.05 MB on Clang. The more complete redundant-parameter pass gets within 35 bytes of all three basic optimizations. The edge counter goes from 72.04 to 6.92 MB of transfer instructions. Those bytes are also in the operator counts and must not be added again.

**What remains** after the default optimizer is 17.85 MB over Binaryen SSA. Local operations account for 8.68 MB, control for 8.01 MB and declarations for 1.08 MB. There are 2,521,697 adjacent matching `local.set/get` pairs versus 1,411 in Binaryen. The number of `br_if` instructions falls from 611,275 to 19,789, and `if` rises from 579,547 to 1,171,033. Both have exactly 12,751,028 bytes of scalar memory operations. These are module bytes. An engine may eliminate many local moves during compilation.

The WAFFLE round-trip comparison uses a [diagnostic adapter](probe/src/main.rs). It indexes the module via a temporary unshared import descriptor, then emits the original shared import with its original limits. It lifts 87,112 of 88,594 Clang bodies and covers 3,760,885 of 3,904,314 scalar sites. Bodies containing atomics, exceptions, passive initialization/drop or tail calls are conservatively copied at this stage. The guest loader still applies its checked MMU transform to the whole module. This is partial round-trip coverage. The separate [analysis-only fork](analysis-only.patch) can index the actual shared import, records address operands by source offset and disables the module encoder in that configuration.

## Forks and other frameworks

I checked the [upstream fork list](data/bytecodealliance-forks.json) and [branch heads](logs/forks). One repository was inaccessible. The relevant forks were examined at pinned revisions. I tested the promising candidates.

- **Bytecode Alliance WAFFLE 0.4.0, `dad4f9c`.** Stock indexing rejects shared memory. The [standalone analysis patch](analysis-only.patch) is small enough to maintain locally for experiments. A clean rebuild from the saved upstream archive produces identical plans on all five binaries. No new full backend is necessary. The SSA frontend is still a second decoder with feature coverage and maintenance costs.
- **[codeandsolder](https://github.com/codeandsolder/waffle/blob/109596547a47580e0b707d904387852f1e509d4b/src/passes/merge_blocks.rs#L50)** has the useful merge fix and [passive initialization support](https://github.com/codeandsolder/waffle/blob/109596547a47580e0b707d904387852f1e509d4b/src/ops.rs#L965-L969), and still rejects shared imports. Upstream `optimize` hit a graph-invariant assertion on four of five inputs, including Clang and BusyBox. It transferred the wrong index array when merging successor blocks. The [one-line fix](merge-blocks.patch) matches this fork. The fixed optimizer and both additional local variants compiled the reference guest object. The diagnostic tree also passed 36 upstream tests with `resolve-inputs` and `skip-identity` enabled.
- **[Portal](https://github.com/portal-co/waffle-/blob/2441c583f88f03608e0ad7a24d787be61050d6e1/crates/waffle-frontend/src/frontend.rs#L250-L263)** is a substantially larger fork. The branch has shared-memory and tag machinery but its frontend skips passive data. I also ran the published `portal-pc-waffle 0.6.0-alpha.1` with exceptions enabled. Full expansion stopped on `MemoryInit` for Clang and rg and `I32AtomicRmwCmpxchg` for the other three. Lazy re-emission on the timer and BusyBox failed Node validation with an invalid data-segment index.
- **[Walrus](https://docs.rs/walrus/0.29.1/walrus/)** works when structured program edits justify keeping the entire module in memory. **[Wirm](https://github.com/composablesys/wirm)** offers instrumentation APIs. The only observed boot incompatibility in this pair was Wirm's legal empty memory section alongside the imported memory. [Lowland's loader](../../distro/packages/kernel/src/mmu.ts#L293) rejects section 5 unconditionally. Removing exactly `05 01 00` from each input made the same boot pass. [Wasabi](https://github.com/danleh/wasabi) is relevant for analysis hooks, but I did not benchmark it. Lowland needs inline checked accesses and byte preservation, with calls on the cold path.

These tools also did a plain round trip of the five unmodified user binaries. Each output below validated in Node. Binaryen required explicit feature flags for rg. The [suite](suite.py) records them. Timings below are one native single-core process per Clang arm including file I/O, with Node validation afterwards. They give a sense of scale. Features, internal validation and work performed differ. Peak RSS measures the host process.

| Native Clang round trip | Output bytes | Seconds | Peak RSS MiB | Lowland smoke with Clang and BusyBox replaced |
|---|---:|---:|---:|---|
| wasm-encoder 0.263.0 | 64,642,780 | 0.71 | 175 | Pass |
| Wirm 6.0.0 | 64,642,829 | 2.66 | 3,988 | Pass after empty-section removal |
| Walrus 0.29.1 | 64,793,478 | 3.51 | 3,378 | Pass |
| Binaryen 133, no passes | 64,642,780 | 5.26 | 1,101 | Clang byte-identical, no separate boot |
| Binaryen 133, `--ssa` | 72,118,480 | 15.62 | 1,250 | Pass |

The round-trip guest tests used the normal v7 MMU loader, independently of the `rfields` planner comparison above. The adapter for WAFFLE does an additional eligibility scan and output validation. Treat its times separately. Validation and one known object hash cannot establish correctness on arbitrary modules.

## Reproduction on the workstation

Local snapshots are under `/home/me/lowland-mmu/compiler/ssa`. The inputs are links to the existing Lowland workbench. Toolchain versions here were Rust nightly 1.102.0, Node 26.15.0, Binaryen 133, wasm-tools and wasm-ld. No Nix rebuild required. To check saved measurements and both planners without using benchmark cores, run

```sh
cd /home/me/lowland-mmu/compiler/ssa
taskset -pc 16-23 $$
ulimit -s 49152
python3 patches.py
./verify-fork
node verify.mjs
node emit-test.mjs
python3 summary.py
python3 chart.py
```

[Clean-fork check](logs/clean-fork) · [Upstream tests](logs/waffle-tests) · [Guest smoke](logs/boot) · [Wirm compatibility check](logs/boot-normalized) · [Cold runs](logs/cold) · [Design context](../../distro/docs/mmu-optimizer.md)

The four patches each apply independently to `data/upstream.tgz`, commit `dad4f9cb1e05014c8e49648bc45e071aad54dca3`. [instrumented.patch](instrumented.patch) includes the others and the counter code. The full build and replay is below. The native suite caches individual `data/<name>.<arm>.json` records. Its original failed rg probes without flags have separate names. The `./replay` script creates a fresh sibling directory before regenerating the data. Benchmark commands assume exclusive use of 0–7 and must be coordinated first. The normal verification commands above use 16–23 only.

```sh
cd /home/me/lowland-mmu/compiler/ssa
./replay
```

I verified the [replay script](replay) through `--prepare-only`, checked its component commands and validated the captured runs. I did not repeat all timed runs after bundling it. The small [join example](inputs/join.wat) can also be checked directly with `wasm-tools print out/join.waffle` and `wasm-tools print out/join.fork`.

