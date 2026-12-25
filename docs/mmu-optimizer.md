# A load-time optimizer for Linux virtual memory in WebAssembly

**Keep the experimental MMU. Retain NOMMU for release.** The largest remaining cost on Clang is the work done on a successful translation. A larger TLB, better placement or an extra prediction cannot remove all those instructions. The next implementation should compile a proof that several accesses need only one check. It must still be able to stop at the first failing instruction, ask Linux for a page and resume safely.

This is a design for a future optimizer. The branch contains the [current local rewriter](../packages/kernel/src/mmu.ts), a small encoding cache and the [Linux MMU port](mmu.md). The two bounded optimizations measured here live in the local workbench. Neither is on the ordinary execution path.

## What we are optimizing

A guest pointer stays a 32-bit virtual address. A linked module can come from Clang, Go or another producer conforming to the Lowland ABI. Validation, translation and compilation take place when a code image first enters the machine. The loader can reuse the resulting `WebAssembly.Module` across Workers and address spaces. No trusted compiler pass, annotated stack slot, privileged source language or new browser feature is required.

The kernel manages physical frames in one shared `WebAssembly.Memory`. It owns page tables, permissions, file pages, write faults and COW. Kernel addresses are direct. Explicit uaccess translates and locks the relevant user page. The current kernel uses contiguous per-CPU storage and declines arbitrary kernel virtual aliases. See [the kernel trade-off](mmu.md#why-the-kernel-stays-direct). This plan changes user code generation. It leaves that kernel constraint in place.

On today's 64 KiB geometry a task has 512 direct-mapped pairs of read and write entries in 8 KiB. Only Linux can make a new mapping legal. A refill can cache an eligible Linux PTE. A hit supplies a virtual page tag and a displacement. The user-side fast path does no accounting writes. In simplified form, for a small unsigned memarg offset and a nonzero width,

```text
entry = tlb[(va >> 16) & 511][access]
extent = offset + width                       // compute in a wide type
if extent > 65536 or unsigned(va xor entry.tag) > 65536 - extent
    execute_precise_access(va, offset, width, access, operands)
else
    original_memory_op(va + entry.displacement, offset, operands)
```

The tag is the virtual page base. A different page sets at least one high bit in the XOR. A matching page leaves only the offset. The reserved top page and the invalid entry encoding must never grant access, including at address zero. A read entry certifies a present, accessible, young mapping. A write entry also requires write permission and dirty state. On this port a writable user page is readable. Keep this implication explicit in the target description. A read hit never authorizes a store.

A hit still costs a shift, mask, address calculation, tag load, comparison, branch, displacement load and add before the guest instruction, plus register moves, control flow and spills chosen by the engine. The displacement normally depends on the pointer. In the [dependent ring](mmu.md#can-prediction-remove-the-address-dependency), a separate, independently produced displacement cut load stalls from 4.62 to 0.39 cycles per link. That improvement did not carry across the command suite. Branches need fetch bandwidth and prediction resources. A correct prediction still leaves arithmetic and cache traffic.

## Proposed IR

Decode the validated original module once. Build a control-flow graph and typed SSA for one function at a time. Use block parameters for the Wasm operand-stack prefix, loop parameters and live locals. Preserve structured labels, multi-value results, exception edges and byte positions. Keep immutable module summaries alongside the function. Release each function's analysis storage as soon as it is emitted.

Represent a memory operation with a source position, virtual base value, arithmetic expression, unsigned memarg offset, access width, read/write mode, alignment and exact Wasm opcode. Keep the value operands of stores, RMWs and lane operations in SSA. Model three separate ordering constraints.

| State | What advances it | What it prevents |
| --- | --- | --- |
| Guest effects | Loads, stores, atomics, trapping instructions, calls and exceptions | Reordering visible effects or replaying expressions after a fault |
| Translation lifetime | A real poll, fault, reentry, signal, context switch, untrusted call or exceptional exit | Using a physical pointer after Linux could have changed the mapping |
| Progress | Bounded guest work along every path | Extending the time to signal delivery or frame retirement by eliminating a check |

A successful guard creates a compiler-only value describing the virtual SSA base, checked byte interval, rights, physical base and translation lifetime. The only permitted uses of the physical base are address calculation and a covered machine-memory instruction. Guest locals, table entries, stored pointers, exported values and continuation records always carry virtual addresses. At joins intersect facts valid on every incoming path. Drop any fact whose lifetime, base identity or rights cannot be reconciled. A callee that can fault invalidates the caller's facts too.

Treat two different virtual pages as potentially aliasing the same physical frame. Reusing an address translation does not license caching a loaded value. Keep guest loads and stores in program order unless a separate, sound memory model proves more. No such proof is needed for the first implementation.

## Passes in execution order

1. **Validate and classify.** Freeze the executable bytes. Validate the module before adding helpers or locals. Record imports, functions, tables, data, tags and start effects. Reject unsupported memory indices, physical waits, guest growth and unknown memory effects. Account for raw memory operations introduced by initialization and helpers separately. Lower active data to an explicit once-per-exec plan. Repeat neither data initialization nor the start function for a sibling.
2. **Recover values and ranges.** Number SSA expressions and decompose addresses as base plus offset, optionally plus a scaled induction variable. Track unsigned ranges and known alignment bits. Model original `i32.add` modulo 2³². Model the memory instruction's offset and last byte as nonwrapping additions. Never infer non-wrapping arithmetic from C conventions or a memarg alignment hint. If the proof needs a range guard, charge that guard in the cost model.
3. **Choose progress boundaries.** Place checkpoints on loop cycles, recursion, indirect edges, long straight-line paths, returns and bulk chunks. Give the optimizer a finite work budget for each region. Keep a shared per-instance budget through nested calls. Compute conservative direct-call summaries only for translating a bounded amount of call-free work. Unknown calls remain barriers. Include the slow path and paths returning from a deep tree of calls. Preserve polls on arithmetic-only cycles where required for retirement.
4. **Coalesce and eliminate.** Use dominance plus a range and permission test. If a previous guard covers the same SSA base, rights, interval and lifetime, use its physical base again. For multiple accesses, try their union. A guard may inspect already valid translations early. It must never invoke Linux early. A speculative failure takes the original path, where each access faults at its original point. Duplicating a short region is acceptable only when its entry state, exits and code budget are explicit.
5. **Exploit frames and loops.** Apply the rules below. Track both fault order and the number of operations remaining until a poll. Keep local address arithmetic virtual even when a nearby memory operation uses a checked physical base.
6. **Lower and verify.** Reconstruct structured Wasm, allocate temporary locals by live range, keep small offsets on memory instructions and move rare precise operations to shared typed helpers. Calculate branch hints after final layout. Revalidate the emitted module and check the stronger translation invariants independently. If an optimization cannot be certified, lower that function with the ordinary checked path. Reject an unsupported input before execution.

### Worked example

Suppose two fields of `p` are read at offsets 4 and 12, both four bytes wide. The operand `p` is an SSA value. The first pass can decide that `[p, p+16)` fits on one page with one read hit. It does not touch any extra guest bytes.

```text
p = evaluate_once()
if read_entry_covers(p, 16)
    a = raw_i32_load(physical_base, 4)
    b = raw_i32_load(physical_base, 12)
else
    a = checked_i32_load(p, 4)
    b = checked_i32_load(p, 12)
use(a, b)
```

At page offset 65,528 the first load may succeed and the second may fault. The fast guard simply declines. If the second operation is a conditional store, a write hit can serve both operations, subject to the port's read implication. A read-only entry sends execution down the precise path. A skipped store must never trigger COW, a file write fault or a signal. After any fault the continuation has the virtual address and already evaluated operands. It must not replay the first load or restart a preceding store.

### Stack and frame access

A stack-looking integer has no intrinsic privilege. Prove that the function uses a particular version of a frame base and identify the small range touched before the next barrier. Guard that actual range, keeping the common field offsets as machine immediates. Split a two-page frame into separately guarded subranges or decline it. A prologue cannot establish a permanent physical frame address across a call, a signal on an alternate stack or a poll. An immutable imported global protects the value of an address, never the rights of its mapping. Use the same rule for TLS, GOT, PIC and ordinary heap bases.

### Loop placement

Require a proven induction update and non-wrapping interval, or a bounded version with those conditions guarded. Test for zero trips before any faultable work. For each stream compute how many complete accesses fit before its next page boundary. Take the minimum over streams, remaining iterations and progress credit. Check the current pages and permissions once for that chunk. Run the original operations in order. Recompute the certificate at a page transition, after a poll and on every exceptional or reentrant edge. A zero-length fast chunk executes one precise iteration to guarantee progress.

Start with constant stride and width. Leave gathers, pointer-chasing loads, unknown strides, mixed atomics and partial overlaps on the precise path until separately justified. Keep the original atomic opcode, natural alignment traps, ordering and indivisibility. A split scalar store resolves both pages before touching either. A fault on the second page invalidates the first translation. Bulk operations retain segment-drop state, zero-length checks, logical bounds and overlap direction.

### Calls, polls and retirement

Linux publishes restrictive mappings before waiting for existing user intervals to end. It cannot release or reuse the retired frame until those holders have gone quiescent. Reading an atomic PTE at every memory instruction still leaves a lookup-to-use interval. The compiler may keep a physical base only inside the current protected interval. Publish quiescence before blocking for a fault or a lock. A poll that enters Linux ends every active proof, including those in suspended callers. A miss that enters a helper is a barrier unless every possible return path is proven to avoid a fault and reentry.

Eliminating non-cooperative signal delivery would still leave a requirement for progress on an SMP machine. In [the call-tree test](mmu-compiler.md#polling-and-frame-lifetime), checking loops and tail calls alone allowed roughly a second of delay before a concurrent fixed remap. The kernel now waits on the active epoch word and gets a targeted wakeup. No time limit can authorize reuse. A slow browser Worker can still delay its siblings.

## Two bounded experiments

Both comparisons start with the same checked Wasm-to-Wasm rewriter and the same 512-slot Linux port. No LLVM pass is involved. The workbench captures use the [matched compiler setup](mmu-compiler.md#controls-and-limits). All four arms run the identical 99,259,175-byte Clang 22.1.8, including the NOMMU control. For this older compiler the MMU hosts adapt the legacy heap instructions to Linux brk. All arms have the experimental sibling cache. The [rebuilt MMU compiler](mmu-compiler.md#rebuilt-compiler-linker-and-archiver) needs neither adapter nor LLVM instrumentation, but its build flags differ and it has no matched NOMMU binary. Use the matched compiler for ratios.

* **One base.** Track the origin of operand-stack values for up to 40 original instructions starting at a local read or tee. Accept a straight-line run only if it consumes no earlier operands, ends with a known result shape and has at least two scalar sites on the same base. Check the union of byte extents and the strongest required right. Substitute a private physical local only at the address-producing uses.
* **Two bases and exits.** Extend that rule to at most two available bases, requiring more covered accesses than guards. Track changes to locals. Permit conditional exits to known empty labels with adjusted branch depths and progress accounting. Probe all bases without faulting before choosing a path. This can group interleaved source and destination fields as well as a conditional store after a field test.

Both stop before a call, an unknown operation, a new control region or a due checkpoint. The slow copy of the region uses the original virtual addresses and individually checked helpers. The fast copy executes the original memory instructions at the original offsets. Exactly one copy runs. The extra copies explain why saving a comparison is worth less than removing an entire operation. A larger IR should be more selective about code duplication.

We used Node 26.15.0 and Firefox 157 on the workstation (Core i9-12900KS). The comparison uses performance cores 0, 2, 4 and 6, four guest CPUs, one fresh Linux boot per cell except for the Firefox build recoveries below, one pass per strategy and a target of ten timed commands per cell. The syntax check has three warmups after a version query. The build uses zlib 1.3.1, `./configure --static`, one warm build and ten fresh copies of the configured tree. Only `make -j4` is timed. Configuration, copying and output checks are outside the measured build. The timer runs from before `posix_spawn` through `wait4`. CPU counters cover the host process tree during the command batch, including Worker, engine and small amounts of harness work. They cannot attribute stalls to an individual instruction. P50 and P90 are nearest ranks. For complete cells, the maximum is the slowest of ten observations, with no estimate of p99 or between-boot variance.

### Clang syntax check

`clang -fsyntax-only sqlite3.i` on the 2,403,086-byte SQLite input. Each time cell gives P50 / P90 / maximum milliseconds. The instruction column divides retired host instructions by input bytes. These are workload measures, including semantic analysis and process overhead.

| Engine | Mode | Time, ms | Instructions/byte | IPC | Instruction-cache stalls | Load-bound cycles |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Node | NOMMU | 429 / 449 / 554 | 1,721 | 1.74 | 19.2% | 21.3% |
| Node | Per access | 1,018 / 1,048 / 1,065 | 6,125 | 2.11 | 21.8% | 20.4% |
| Node | One base | 967 / 1,007 / 1,057 | 5,506 | 2.06 | 21.7% | 20.2% |
| Node | Two bases and exits | 962 / 989 / 992 | 5,372 | 2.07 | 21.9% | 19.6% |
| Firefox | NOMMU | 566 / 574 / 579 | 1,836 | 1.50 | 21.8% | 23.0% |
| Firefox | Per access | 2,755 / 2,965 / 2,975 | 5,460 | 0.91 | 41.5% | 24.4% |
| Firefox | One base | 2,416 / 2,474 / 2,522 | 5,035 | 0.97 | 39.7% | 24.1% |
| Firefox | Two bases and exits | 2,188 / 2,300 / 2,426 | 4,938 | 1.04 | 37.7% | 23.7% |

Across the compiler's 4,310,912 scalar sites, one base replaces 1,138,359 inline checks with 369,091 guards. Two bases and exits replace 1,680,268 with 628,878. The resulting static reductions are 17.8% and 24.4%. Module size falls from 335.2 MB to 295.2 and 280.7 MB. These are decimal MB. The fallback still contains accesses and may execute checks. The static difference cannot predict dynamic savings on its own.

On Node, the larger pass cuts instruction count by 12.3%, retired branches from 3.08 to 2.61 billion per command and median time by 5.5%. On Firefox it cuts instruction count by 9.6% and median time by 20.6%. Firefox delivers more instructions per cycle and spends a smaller share of cycles stalled on instruction delivery. Its load-bound fraction barely moves. The two cycle shares overlap and have different denominators between runs. Even the best syntax medians are **2.24× and 3.87× NOMMU**. Median time to spawn is 60–70 ms. Removing it completely would still leave the same decision.

### Parallel zlib builds

Times for `make -j4` are P50 / P90 / maximum milliseconds except for the two individual Firefox control times. Instructions are billions per build. The command launches a different mix of programs from the syntax check. Its wall clock depends on concurrent compilation, scheduling, launcher overhead and linking. The counter window includes all four cores.

| Engine | Mode | Time, ms | Instructions, billions | IPC | Instruction-cache stalls | Load-bound cycles |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Node | NOMMU | 1,881 / 1,958 / 2,026 | 37.44 | 2.09 | 9.9% | 23.2% |
| Node | Per access | 2,058 / 2,388 / 2,590 | 66.47 | 2.13 | 13.1% | 21.4% |
| Node | One base | 1,995 / 2,273 / 2,387 | 65.76 | 2.18 | 12.4% | 20.5% |
| Node | Two bases and exits | 2,108 / 2,515 / 2,677 | 65.21 | 2.03 | 14.1% | 22.7% |
| Firefox | NOMMU | 1,889 and 1,788 (n = 2) | 32.21 | 1.78 | 12.5% | 21.9% |
| Firefox | Per access | 3,551 / 3,629 / 3,649 | 88.76 | 1.89 | 17.3% | 18.6% |
| Firefox | One base | 3,837 / 3,918 / 3,950 | 89.03 | 1.88 | 16.5% | 18.6% |
| Firefox | Two bases and exits | 3,832 / 3,866 / 3,908 | 88.80 | 1.91 | 16.0% | 18.3% |

The Node one-base median is 1.06× NOMMU. Its P90 is 1.16×, and it retires 1.76× as many instructions. Two bases save a further 0.55 billion instructions but take longer than the ordinary checked build in this sample. Median time through the initial spawn is 14 ms on NOMMU and 41–53 ms on MMU. This measures the launcher for make. Child spawns and scheduling are still inside the remaining time. There is no consistent wall-time win across the two commands.

Firefox's original checked transform has the lowest observed MMU median. Both optimizations take about 8% longer. Retired instructions barely change. The first spawn alone takes 226 ms for the original transform, 340 ms for one base and 370 ms for two. A shorter instruction path through the parser cannot move most of this build. The differences in boot grouping and launch latency mean small rankings are especially uncertain.

**Firefox build control incomplete.** The two NOMMU times are individual observations. The counters average those two commands. There is no reliable Firefox build ratio or tail estimate. After an unsuccessful four-command pilot, we limited recovery to seven attempts at two builds per boot, with one warm build and a fresh guest each time. Only one of seven NOMMU boots completed this protocol. Six logged RCU stalls. For two bases, five of six boots completed and one timed out before the measurement window. We summed counters over complete windows and divided by the number of timed builds. The shorter boots can differ in tiering and scheduling. They used the same browser settings, thread count and workload.

Both original ten-build Firefox runs for NOMMU and two bases timed out after 360 seconds. The guest reported an RCU stall on CPU 2 and a starved RCU thread in each. The control returned four times between 1,689 and 1,870 ms before stalling. It never reached output verification. The two-base run completed its warmup and stalled during its first timed build. These observations cannot identify the cause or establish a failure rate. No incomplete window contributes time or counters. All included builds produced identical SHA-256 digests for `libz.a` and `example` across hosts and engines. Each included build’s linked example ran successfully after timing ended. The reported quantiles describe **completed commands only**. Neither these numbers nor the instruction counts isolate the cost of a particular load.

### Why these particular optimizations?

| Proposed change | Expected benefit and limit |
| --- | --- |
| SSA and frame-base reuse | Recover repeated address calculations that a short stack scan misses. The measured two-base pass still leaves 2.63 million ungrouped sites. Some have no reusable address. Stack and frame lifetime end at real barriers. |
| Page-bounded loop chunks | Amortize tag, displacement and split checks across a stream. In an earlier [BusyBox experiment](mmu.md#whole-command-hardware-counters), each input byte cost 81.3 instructions on stock versus 277.0 with the then-current MMU. Another version with branch hints took 225.4. These are distinct builds. A linked-list traversal usually lacks a provable span. |
| Smaller hot blocks | Reduce instruction delivery and spills in large functions, especially in Firefox. Inspect generated code in each tier. Moving every operation into a shared helper [hurt some engines](mmu-compiler.md#code-layout-across-engines), even when instruction stalls fell. Keep hot loads inline and share the cold suffix. |
| Poll placement | Remove redundant checkpoints only when the remaining edges still bound the work. Loop-only polling saved approximately 14–17% in two full Node compiles but failed the call-tree progress test. Treat this as an upper-bound control for the workload. |
| TLB layout | Keep the simple direct table and target fewer probes. The measured earlier second-bank policy imposed a substantial cost on hot entries that never returned to the primary bank. Revisit associativity only against a demonstrated conflict workload. |

### What prediction can buy

In a separate one-boot control, Clang ran in private memory with a range guard that always passed. Replacing the conditional trap with a select of the real address or an invalid sentinel changed the Firefox median from 1,108 to 828 ms and retired branch misses from 38.11 to 11.91 million per command. Chromium went from 516 to 530 ms and WebKit from 534 to 569 ms. These PMU runs use the ordinary statistical median of ten samples. The browser process tree includes other branches. A conditional move removes a branch but creates an address dependency. Neither control can repair an invalid mapping and resume a Linux fault.

For disassembly, four hot functions were extracted from the same compiler. Calls to other functions became typed imports. A zero-argument-value early return allowed the shells to tier up without running the extracted code on fabricated compiler state. In the lookup routine SpiderMonkey 140 Ion emitted a comparison and a taken jump over an inline trap at the first high-limit guard. V8 TurboFan and JavaScriptCore GTK OMG branched away on failure. Four alternative encodings of the trap produced the same first branch in Ion. All three shells used conditional moves for the select control. In the lexer, Ion had 268 jumps over inline traps, versus five in the semantic-analysis routine. Layout depends on the surrounding code. These shell snapshots help explain the hypothesis. They do not identify missed branches in Firefox 157 or establish Safari performance.

## Prior art and boundaries

| System | Technique to borrow | Where the analogy stops |
| --- | --- | --- |
| [QEMU softmmu](https://qemu.googlesource.com/qemu/%2B/91d0d16b44c93fa82cf76ae12990ce3aa96096c9/accel/tcg/cputlb.c) | Cache a checked page and an addend. Separate permissions, exceptions and slow operations. Invalidate before reuse. | TCG controls native code generation. The browser chooses registers, branch layout, inlining and tiers here. |
| [Lightweight Fault Isolation](https://www.scs.stanford.edu/~zyedidia/docs/papers/lfi.pdf) | Group offsets from the same base and use one guarded base for several operations. Minimize the definition sites that the verifier must reason about. | A reserved machine register and an address-space mask can confine accesses to a region. They cannot express Linux file aliases or private first-write transitions. |
| [Strato](https://www.usenix.org/conference/usenixsecurity13/technical-sessions/presentation/zeng) | State the assumptions of an IR-level check explicitly and verify them after lowering. | Our final representation is portable Wasm. The optimizer cannot depend on a particular machine backend preserving a preferred performance shape. |
| [XFI](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/xfi.pdf) | Require a dominating guard for a range. Independently verify every permitted use of the guarded address. | The C stack is addressable guest storage. Wasm's engine stack is a separate object and cannot certify C stack pages. |
| [Umbra](https://commit.csail.mit.edu/papers/2010/zhao-cgo10-umbra.pdf) | Use reference locality to bypass repeated metadata lookups and evaluate the cost of the instrumentation itself. | A cached translation becomes stale even when the application value has not changed. An instruction-local cache needs both rights and revocation. |
| [AddressSanitizer](https://github.com/google/sanitizers/wiki/AddressSanitizerAlgorithm) | Use a cheap inline test, an uncommon out-of-line handler and explicit handling of partial coverage. | A permission shadow can allow or reject a location. The original data address normally differs from the physical address here. A Linux fault may legally repair the mapping and return. |

## Compilation budget and cache

Pay once per immutable image version. Avoid any analysis proportional to the product of the number of sites and the number of blocks. Retain module-level types and compact call summaries. Decode each selected function into a temporary arena, compute dominance and use sparse worklists for value ranges. Bound loop refinement, the number of versions and duplicated bytes. Never keep a whole Clang module in object-per-instruction SSA. Emit directly into bounded output chunks and discard the function's graph.

Use the current checked rewriter as the fallback and the following **proposed engineering budgets**, subject to measurement.

* For a small, cold command, do no speculative cloning unless it reduces estimated output size. For large images, begin with a cap on extra optimization time of 10% of baseline transformation time and a per-function analysis cap of 8 MiB. Fall back to checked scalar lowering if the cap is exhausted. Do not allocate an additional module-sized IR. Check budget accounting against both host RSS and guest RAM. These budgets are design choices, not browser limits.
* During the matched syntax runs, Node's one cold image preparation took 2.75 s with the ordinary transform and 3.80 s with two bases. Firefox took 8.03 and 9.32 s. That interval includes validation, transformation, module creation and cache preparation. At the observed median savings it takes roughly 19 Node or three Firefox syntax checks to repay the extra cold cost. This is a break-even estimate from single cold launches. The comparison host predates the encoding cache and includes the legacy heap adapter.
* The normal branch now avoids many temporary byte arrays and reuses up to 16,384 repeated scalar encodings within one transform. It copies code bytes, never page translations. On the rebuilt 64.64 MB compiler the emitted image is 302.14 MB. Reusing encodings left all ten tested module hashes unchanged. The [first-launch measurements](mmu-compiler.md#first-launch-on-the-ordinary-host) are separate from the older compiler comparison. A larger IR must justify its incremental cost against that faster encoder.

Key a cache entry by the exact immutable executable snapshot or its verified content digest, transformer and verifier versions, ABI and helper signatures, page geometry, TLB layout, memory model, allowed feature set and polling policy. Include loader decisions that change emitted code, including data extraction and import rewrites. Treat a build ID as a lookup hint unless checked against the content. Never key by pathname, inode number, physical placement or an unvalidated file timestamp. Invalidate on content replacement. Bind roots, per-task TLBs, addresses, relocation values and mutable state at instantiation.

Use a byte-bounded machine cache with one outstanding compilation per key, shared across sibling execs. The current [ordinary cache](../packages/kernel/src/images.ts) is limited to four entries and 8 MiB of source per lineage. It cannot retain this compiler. The benchmark cache retains the large images. A production cache must also account for generated and compiled code, live instances and Worker references. Eviction stops future reuse. It must not invalidate an outstanding call. Prevent two waiters from repeating a module's once-per-process initialization.

Persist immutable input and transformed bytes only with provenance and verification. A stable HTTP response and streaming compilation are worth testing for engine-native code caching. Measure cold browser startup, reloads and cache eviction separately. There is no persistent compiled-code hit in the reported numbers. Treat absence of an engine cache as normal. A cache read must preserve the same validation boundary as a fresh transform.

## Loader and code publication

Keep typed Wasm as the unit of validation and compilation. An ELF envelope could carry standard dependency, relocation and segment metadata if upstream packaging justifies it. That choice is independent of the optimizer. Page-aligned clean data can use private file mappings and Linux COW. Copy and zero partial pages or overlapping initializers in their original order. Keep module data, mutable globals and TLS lifetimes separate.

The same interface should serve the dynamic loader and JIT. Map data, acquire a stable executable snapshot, validate and transform it, bind imports, resolve symbols, then publish typed table entries. Make publication explicit. An executable data page cannot itself be called. A change to its bytes creates a new code version. Existing frames retain their original snapshot. Remapping ordinary data never requires recompilation. The branch demonstrates [limited publication](mmu.md#load-once-and-reuse-compiled-code). General dynamic linking, symbol versioning, unloading and a complete fork continuation transform remain separate work.

## Verification and stopping rules

The verifier should reconstruct control transfers from the emitted Wasm, then require an allowed origin and a covering guard for each raw access. Limit direct metadata reads and writes to known task-local regions with fixed derivations. Require checks on every transfer into a fast block, including table transfers, exceptional entries and branch targets. Reject arbitrary calls into injected helpers, unapproved imports, active writes at instantiation, escaping physical values and bypasses via bulk, atomic or SIMD operations. Also check that every unbounded cycle and every finite chain of calls meets the progress budget. Wasm validation alone proves typing and structure. This stronger verifier has not been implemented. Keep the existing one-trust-domain assumption.

Before adopting an optimizer, require differential tests against the checked path over every supported opcode and near-page offset. Exercise zero-trip loops, wraps, conditional COW, aliased file pages, traps after a side effect, signal repair and escape, stale callers below a faulting callee, recursion, exceptions and passive-segment drops. Force the reader to pause between lookup and access while another Worker tries to reclaim and reuse the frame. Also test a sibling blocked on the mmap lock during a flush. Keep a canary in the reused frame and require that no stale access modifies it.

Repeat the whole-command comparison on independent boots and all three browser families before considering a cutover. Include native Safari on Apple silicon, cold and warm launches, mapping-heavy search, serial and parallel builds and sustained compilation. Publish per-command P50, P90, maxima, counter windows, output checks, peak memory and worst retirement delay. Set a release threshold before that larger study. A code-size win, a lower miss rate or a fast component loop alone cannot justify deleting NOMMU.

## Reproducing the local experiments

The local workbench on the workstation is at `/home/me/lowland-mmu`. The following paths are relative to that directory. The research variants and generated compiler images live outside the three Git worktrees.

* `compiler/regions/README.md` lists the exact build, validation and timing commands. See `compiler/regions/region.js` for the two passes and `compiler/regions/results.json` for per-command summaries. The corresponding logs retain each sample and the perf files retain the raw counts. `results.py` checks command exits, example execution, archive and executable hashes and counter coverage before pooling complete windows.
* `compiler/plan/README.md` covers the rebuilt compiler, the launch pairs and the byte-for-byte encoder checks. `engines/guards/README.md` locates the extracted functions and assembly for the branch and select controls.
* [The branch test instructions](mmu.md#replay-on-the-current-branch) exercise the ordinary host. The ordinary MMU setup used Linux `aae0603d10ca`, musl `e124dc67` for the rebuilt toolchain and the encoder from distro `ecd2db130` for the ordinary host. The MMU kernel SHA-256 was `47dd46e4a94fad69db2e8d34065068eec2f869279501b3df76f1f0cf75fd89bb`. The NOMMU reference was Linux `4e884b98` with SHA-256 `d3200c363bd89eb5fddda0ea1f104dc26257aef356497d84b527398a4351cd6d`.
