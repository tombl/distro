# Compiling on Lowland

## Latest measurements

See [regions](regions/README.md) for the last two guard-sharing strategies and [plan](plan/README.md) for the MMU-native Clang, lld, llvm-ar and first-launch tests. The [optimizer design](../distro/docs/mmu-optimizer.md) distinguishes the matched legacy compiler measurements from the ordinary host and rebuilt tools.

21 December 2026. Timings run inside Wasm Linux on the workstation using four vCPUs under Node. The process tree is pinned to CPUs 0,2,4,6. Fixture assembly, probes, builds and correctness checks use 16–23 outside the Nix daemon. One timed suite runs at a time.

## Comparability

Both compiler arms execute the **same** 99,259,175-byte Lowland Clang 22.1.8, SHA-256 6fc972ab1f9b906207c1308b294376ba2117c7cb43ec135b7df6cddfbb73fcc2. [Environment](env) · [shared fixture hashes](/var/tmp/lowland-compile-suite/inputs.sha256). Clang, lld and llvm-ar use old musl, linked with its NOMMU heap allocator. There is one growth instruction and two size instructions per compiler tool. [The experimental bridge](bridge.py) lowers these operations to the existing Linux brk syscall, checks the maximum, and returns the old page count or failure. The prebuilt allocator serializes changes to the break. No guest instruction grows physical memory. Only use this shim on these known inputs. No general semantics for racing guest applications, direct brk usage or mixed allocators are implied. Normal Lowland MMU packages still reject memory.grow. This compiler build disables input-file mmap, so the experiments primarily measure translation of the compiler's own data. [Rebuilding with mmap](plan/README.md) is a separate comparison.

All input hashes, flags and guest directories match those agreed for the shared suite. C2 uses sqlite3.i from the existing clang-bench-inputs. C2b uses the unmodified sqlite3.c 3.50.4 amalgamation. Both original roots hide mmap declarations in their compiler sysroot. The original [failed invocation](ccstock-big.log) is preserved. Only C2b uses the same [header overlay](/var/tmp/lowland-compile-suite/headers/sys/mman.h) in each root. The compiler can now emit code referencing mmap, which is sufficient for this compile-only benchmark.

The stock comparison here is the original NOMMU kernel plus an experimental [sibling cache](stock-cache.py). It is independent of the other thread's optimized worker experiments. Both hosts keep up to 200 MiB of immutable source snapshots, distributed with a compiled module to future Workers on this machine. Both compare all source bytes before reuse. Sizes are used to limit duplicate insertions only. An equal-length replacement misses the old entry. The warm lookup includes about 15 ms comparing Clang's 99 MB, plus kernel copies and Worker overhead. The MMU baseline is Linux 7ccb4df345e1, distro 189f81961, musl e124dc67 with the above two benchmark modifications. Make and BusyBox are built for the appropriate libc. [GNU Make 4.4.1](make/README.md) is verified independently.

## Reading the runs

[Guest timer](time.c) · [machine setup](rootfs) · [driver](run) · [quick comparison](commands.html) · [counters and instrumentation](status.py). Guest CLOCK_MONOTONIC covers posix_spawnp through wait4. Logs report total microseconds then time to posix_spawnp return. The latter includes child setup through exec handoff, task scheduling and any loader work that blocks the parent. Subtract per observation before summarizing. The remaining interval includes execution, syscalls, faults and teardown. A local wait4 reports almost all child CPU time as system time even on arithmetic-heavy code. Do not infer a syscall fraction from ru_stime. The diagnostic run wraps guest syscall imports separately. Those wall durations also include blocking and descheduling.

The series named c1 has a cold hello, 11 further hello compilations, 10 version invocations and two C2 compiles. C2 is warm at the module level. The first occurrence can still cause new V8 tiering. C2b uses a fresh boot with an initial clang --version, followed by a single measured compile. Counts use perf stat with a control FIFO around only C2b. Counting all active threads captures tiering and Linux overhead too. The first analysis compares separate processes, not rank estimates from one or two observations.

The first zlib script measured configure on a fresh tree, make -j1, three links and make -j4 after clean. It verifies the example after linking and after parallel build. The shared [ubench runner](joint/ubench.c) from the benchmark thread rebuilds the tree for every command and records process counts. These results must remain separate. In all cases the guest compiler and make run inside Lowland. No host compile time is folded into the guest metrics.

## How to reproduce locally

Use the workbench root /home/me/lowland-mmu. The model snapshots, compiler inputs and existing timers are preserved. Use an unused output name to retain the recorded runs. The shell builds the ramfs on the E-cores and shifts the benchmark process to the designated P-cores.

```sh
taskset -c 16-23 bash
source compiler/env
(cd /var/tmp/lowland-compile-suite && sha256sum -c inputs.sha256 && sha256sum -c headers.sha256)
compiler/run ccstock c1
compiler/run cc c1
compiler/run ccswap c1
compiler/run ccstock zlib
compiler/run ccswap zlib
python3 compiler/times.py compiler/cc{,stock}-c1.log
python3 compiler/status.py
python3 compiler/rings.py
python3 compiler/rg/summary.py
```

The order for reconstructing the scratch variants is bridge.py, stock-cache.py, profile.py, promote.py and layout.py. Run perfrun MODEL big-header front on only one model at a time. Avoid concurrent rootfs generation. The compact candidate ccsmall calls internal Wasm access helpers. The ccswap candidate promotes a victim to primary on a miss. ccwalk keeps the same 256 primary slots but walks the page table on every miss. cc512 reuses all 8 KiB for 512 primary slots. An early incorrect ccwalk diagnostic omitted assignment of the cached slot and is quarantined in rejected. It was corrected and rerun before any ccwalk timings. The primary control and promotion candidate never had that issue.

[Real ripgrep 15.2.0](rg/README.md) has both buffered and file-mapped modes. gate measures the original host with a resident file but no live rg ancestor. warm adds the matched sibling cache to both applications. Verify the LOAD lines before interpreting the timings. [Raw summary](rg/results.json).

## One direct cache

See the [measured compiler report](../distro/docs/mmu-compiler.md), [policy chart](tlb.html) and [joint results](joint.json). cc512 is the original direct replacement prototype. ccv4 is the rebuilt branch, including removal of two unused scratch locals. Both carry the benchmark allocator adapter and sibling cache. The Linux binary stayed identical. The rebuilt branch without either modification is models/v4.

- python3 compiler/release.py derives ccv4 from models/v4. The matched stock host is ccstock. Run compiler/next for the quick-stall and repeat-top counter suites. This replaces files with the same names. Use a fresh copy to preserve the original samples.
- compiler/run cc512 joint-suite runs three iterations of ubench in the MMU guest. Use ccstock for the baseline. Save stdout and stderr to compiler/MODEL-joint-suite.log before running python3 compiler/compare.py.
- compiler/recheck runs the fixed and regex search modes for both ripgrep builds and the BusyBox gate. The ripgrep driver reuses existing JSON files when present.
- compiler/plan/ar-check compares the real MMU-built llvm-ar and the host archiver. It runs once on the branch and once with file mmap tracing. The prebuilt Clang benchmark above is unaffected.
- compiler/record ccv4 ccstock and compiler/dump ccv4 112091 collect perf samples and V8 disassembly. Use index 112089 in ccstock. The two transform imports change the index. Existing files in record-ccv4 and record-ccstock contain the matching runs. The native-code dump uses E-cores with timing discarded.
- python3 compiler/compact.py builds the experimental out-of-line wrappers. compiler/footprint.mjs measures the bytes after transformation and validates each variant. compiler/pollcheck compares the first polling controls on a single virtual CPU. The configuration with polling disabled cannot provide forward progress for an SMP shootdown.

## Current launcher and counter controls

The latest mainline experimental snapshots are models/v5 and models/ccv5. Linux aae0603d10ca adds [direct shootdown wakeup](retire/README.md). Distro c628a717d exercises two writers, and 3ac7a9c1d reuses encoder scratch storage. [Current paired chart](joint.html). The generic LLVM check is [plan/ar-check](plan/ar-check). The clocked runs of the old application binaries use the explicit adapter described above.

Measured rewrite times in three fresh Node processes per variant were 3.56 s before and 2.33 s after. Peak process RSS medians fell from 1,722,664 KiB to 1,418,268 KiB. Engine construction took 469 and 444 ms respectively. All outputs matched byte for byte. See [cold-final.log](cold-final.log) and [the eight other binaries](check-v5.log). The load-time script cold.mjs uses a source read before the start timestamp, then transforms, constructs a synchronous module and records peak RSS before hashing it. For a full Linux launch after that change, the first small compile took 3.60 s and the following 11 took 98.58 / 129.59 / 541.43 ms at P50 / P90 / max. The outlier spent 497 ms in spawn. See [ccv5-compile.log](ccv5-compile.log). A byte-identical rewrite cannot resolve the cost of executing the resulting instructions.

The benchmark-only [private memory controls](oracle.py) rewrite only the old Clang module on stock NOMMU. They do not implement mmap. Scalar and SIMD memory accesses are varied. Original data, bulk, atomics and heap instructions stay in the original memory. The extra shadow memory is explicitly defined for this fixture. All shadow entries are zero. No aliasing, task-private RAM relocation, width correction, real permissions, polling or fault path is provided. The high and branch cases presume everything fits below one GiB. These are idealized instruction costs on this workload. A fast result is a reason to test the mechanism, never a correctness result.

Run python3 compiler/oracle-results.py, or reconstruct the snapshots with python3 compiler/oracle.py and time each with compiler/perfrun idealstockNAME quick stall. Each invokes clang --version and two warmups before measuring six compilations with -fsyntax-only on sqlite3.i. The raw rewrite drops custom sections. Empty adds a metadata memory. High uses a high-address trap. Branch selects a masked address on high pointers. Shadow checks a zero word and traps on mismatch. Add uses the word as a displacement without any permission check. Checked checks its low bit before using it as a displacement. Recording a near-tie of shadow and checked on the same screen does not establish that the address dependency has no cost.

## Three-engine compiler follow-up

Use compiler/browser-compile and python3 compiler/browser-summary.py for the single full build comparison. These drivers skip logs marked successful. compiler/browser-parse uses fixtures prepared by the following. All paths assume the workbench root on the workstation. Wait for other P-core runs to finish before starting any timing campaign.

```sh
cat compiler/header compiler/browser-parse-init compiler/footer >compiler/init
for m in ccstock ccv5; do
  compiler/rootfs "$m" browser-parse
  cp compiler/ramfs "compiler/parse-$m.cpio"
done
compiler/browser-parse
python3 compiler/browser-parse.py
compiler/browser-pmu mix
python3 compiler/pmu-summary.py
```

The browser driver starts a fresh Playwright process per arm and boot. Each parse boot starts with a version query and three untimed syntax checks. The recorded ten fresh processes run clang -fsyntax-only sqlite3.i inside Linux on four vCPUs. Timing order reverses for the second of three boots. The separate counter run starts perf via its control FIFO when the console reports the last warmup and stops when the last measured command returns. Console event delivery can slightly shift those boundaries. The browser and its descendants, host and background JIT work are included. IPC is for the entire event interval. The eighth mixed counter, cycle_activity.stalls_l1d_miss, often reported zero in this group and should be discarded. The others ran without multiplexing. Do not add stall percentages.

The extended Node/Playwright harness is now in distro/scripts/bench-busybox.js and its C timer. compiler/check-suite builds that timer against MMU musl and runs positive and negative checks. compiler/sqlite3-ref.o was built with the host SDK using the same name sqlite3.i and -O2 -c. Both the reference and all six guest builds had SHA-256 11bbb2ec4018b6771d3a9fc93a9555c43bc52f92625fcd1a6dae3af7baa21c72. For reproduction use the guest driver's adjacent wasm32-unknown-linux-musl.cfg via --config. Omitting the file changes target features and fails byte comparison.

## Alternative lookups and polls

The untimed compiler/placement.py diagnostic counts only successful inline accesses. It uses a separate instrumentation memory for per-site last displacement, last virtual page and per-page histograms. It runs the workload saved as compiler/profile.ramfs. Of 463,496,673 hits during parsing, a single displacement covered 210,515,731 hits (45.4%) and identity covered zero. Per-site displacement changed on 32,405,418 accesses (7.0%, including first use). For deflate.c the most popular address page also carried 48% of hits. Changing the way we looked up the hot page lost despite high predictability.

Use python3 compiler/stack-probe.py then compiler/pollmodel ccstackselect ccfixed ccstack ccstack2. Each arm has six counted one-vCPU syntax checks after two warmups. ccstackselect chooses the constant slot after inspecting the page. ccfixed tries a fixed slot then the ordinary access helper. ccstack and ccstack2 try a fixed slot before an ordinary lookup, with one or two copies of the final memory instruction. Fixed-slot probes must also reject the zero tag that clears slot 127. The normal probe relies on a deliberately mismatched initial tag in slot zero. Do not extrapolate that property to arbitrary slots.

compiler/dense-kernel builds a temporary arch/wasm-only change and reverts its two source files. compiler/dense.py builds matched hosts with 65,536 pairs of 32-bit displacements and uses the new user_tlb_dense ABI. Rebuild normal Linux with ./kmake -j3 vmlinux.wasm after the experiment. compiler/pollmodel ccdense ccdenseand ccdensepair exercises three variants. Each reserves a contiguous 512 KiB per task. The invalid displacement is all ones and valid displacements have the low 16 bits clear. ccdense shifts the low half into the high half and combines it with the original page offset for a single unsigned extent check. The one-byte case just tests bit zero. The archived dense-proof.log has 216 successful remap canaries. The slight observed time difference costs far more storage and 16% more instructions than the 8 KiB default.

compiler/rank.py tests checking one side of a call or return when the destination function index modulo N does not strictly increase. compiler/demand.py isolates the cost of querying a never-set flag. The latter has no producer and is safe only as a timing control in this single-vCPU fixture. Use python3 compiler/pollsummary.py to read all onecpu logs. Neither gave a compelling win under comparable progress requirements.
