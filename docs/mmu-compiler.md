# What happens when the guest runs Clang?

**The current MMU still misses the performance goal.** A warmed compile of SQLite takes roughly 2.5× NOMMU time. Most of this gap is in the running compiler. Replacing the secondary TLB fixed a much larger slowdown. The remaining cost is paid even when practically every lookup hits.

The [runtime transformer](../packages/kernel/src/mmu.ts) uses 512 direct read/write pairs in the same 8 KiB per task. Linux clears it on a generation change or when switching address spaces. The ABI is unchanged. Rebuilding the matching Linux change produced the same kernel bytes. All 82 host tests and ten four-vCPU guest checks passed, including remapping, COW, signal delivery, truncation, partial uaccess and code publication.

## How a warm page became expensive

The old cache had a direct primary bank and a second bank indexed by a different hash. The first miss evicted the previous occupant to the second bank. A subsequent hit there **left it there**. One cold access could make every future access to a hot page run through a helper until the cold entry itself was evicted. Counting page walks alone hid this effect.

The diagnostic instrumented the Wasm generated for Clang 22.1.8 running `clang -fsyntax-only sqlite3.i`. Every variant executed 463,522,870 inline probes and took 459 Linux faults. A slow path includes misses and accesses that need more precise bounds checks. Refill walks exclude the separate split and bulk machinery.

| Replacement policy | Slow paths | Share | Refill walks |
| --- | ---: | ---: | ---: |
| Keep secondary hits in place | 114,159,306 | 24.629% | 7,009 |
| Promote every eighth hit | 933,308 | 0.201% | 7,063 |
| Promote every hit | 474,673 | 0.102% | 7,067 |
| 256 direct slots | 474,673 | 0.102% | 455,525 |
| **512 direct slots** | **26,197** | **0.00565%** | **7,005** |

A separate boot per row compiled `clang -O2 -c sqlite3.c` after loading Clang with `--version`. These are single observations, with no probe instrumentation. All arms produced the same 1,343,792-byte object. Counters apply to the whole Node process tree inside the timed region, including guest Linux and V8 background work.

| Configuration | Seconds | Through spawn return | Billion instructions | L1i data stall cycles / cycles |
| --- | ---: | ---: | ---: | ---: |
| NOMMU | 13.68 | 68 ms | 150.4 | 11.1% |
| Secondary hits stay put | 87.61 | 67 ms | 1,139.6 | 15.8% |
| All accesses through helpers, old policy | 79.13 | 67 ms | 1,012.7 | 13.5% |
| Promote every hit | 37.99 | 70 ms | 557.7 | 14.1% |
| **512 direct slots** | **39.41** | **82 ms** | **551.1** | **14.8%** |

Promotion and 512 direct slots reversed order on the preprocessed source, 39.42 versus 38.31 seconds. Neither single comparison establishes a speed advantage. The direct version removes the second hash, spill logic and sentinel conversion. It costs more on deliberately colliding pages. In the [dependent ring](../scripts/bench-pagewalk.c), alternating two pages 64 MiB apart rose from 3.61/3.80 ns per link to 5.03/5.14 ns P50/P90. Promotion took 4.53/4.62. Two adjacent pages took 2.78/2.82 on the direct version. This is a remaining layout sensitivity.

## Warm execution and the core

Rebuilt branch, four virtual CPUs, Node on the workstation. Load Clang with `--version`, compile `sqlite3.i` once, then count a further two compiles, all at -O2 in the same boot. The initial compile was 13.15 s on NOMMU and 33.25 s on MMU. The two subsequent runs were 11.97 and 11.78 s versus 29.12 and 30.74 s. The 1,295,411-byte objects matched. Spawn returned in 60–82 ms. Even removing the entire measured launch interval saves less than 0.3% of MMU time.

Intel top-down counters during the latter pair gave 45.1% front-end bound on stock and 48.2% on MMU. Fetch latency rose from 31.0% to 36.5% of slots. Memory bound was 9.3% on both. These fractions have different denominators. Total slots rose from 753 billion to 1,908 billion. A similar fraction represents much more work.

A separate six-command syntax-only sample after two warmups took 423 ms versus 998 ms at the median. Both include about 60–66 ms through spawn. Instructions rose from 25.59 to 77.54 billion, and cycles from 14.27 to 37.87 billion. Cycles bound on loads rose from 2.94 to 7.14 billion, a decline in share from 20.6% to 18.9%. Branches rose from 4.88 to 15.26 billion. Although the misprediction rate fell from 1.39% to 0.88%, the absolute count nearly doubled. Memory ordering clears stayed at about 3.68 million. This evidence favors cutting the number and size of instructions executed per access. It does not establish an individual load's dependency latency.

## Shared command suite

One boot per arm, rotating the order each round. Each cell gives the first observation then both further observations, in milliseconds. Setup and post-checks are untimed. Only the very first hello invocation starts with an empty Clang cache. Configure can pay to load additional tools. Every build starts in a fresh tree. The last check executes the linked example. The process count comes from the change in /proc/stat and includes incidental tasks.

| Command | NOMMU | MMU with 512 slots | Processes |
| --- | ---: | ---: | ---: |
| clang -O2 -c hello.c | 359 / 67 / 67 | 4,578 / 75 / 75 | 1–2 |
| zlib configure --static | 3,837 / 3,613 / 3,480 | 5,301 / 2,225 / 2,299 | 96–97 |
| make -j1 | 3,699 / 3,193 / 3,163 | 7,452 / 4,733 / 4,896 | 47 |
| make -j4 | 1,955 / 1,701 / 1,853 | 2,399 / 2,063 / 2,084 | 47–48 |
| clang -o example example.o libz.a | 168 / 163 / 154 | 172 / 182 / 181 | 6 |

A separate burst of 11 hello compilations after one initial launch gives P50/P90/maximum 75/77/78 ms versus 104/163/600 ms. The worst MMU launch spent 555 ms before spawn returned. The burst includes early V8 tiering and has much longer tails than the two hello commands interleaved with builds. The faster warm configure result includes a different process memory and spawn path. It cannot be attributed to translation speed.

## Controls and limits

The benchmark uses the same installed Lowland 99,259,175-byte compiler binary in both arms. It has an older musl allocator. A benchmark-only load-time adapter lowers its serialized size and growth operations to Linux brk. It never lets the executable grow RAM. The actual branch still rejects guest memory.grow. This compiler uses buffered input, even on the MMU kernel. Both compilation roots use the same sys/mman.h overlay for the raw amalgamation because the prebuilt sysroot omitted mmap declarations. The preprocessed input requires no overlay.

Both hosts have an experimental 200 MiB source and module cache shared between sibling Workers. A cache hit compares all source bytes and costs around 15 ms for this Clang. The process optimizations from the separate exec investigation are absent. The benchmark includes no LLVM instrumentation pass. The compiler and timer execute inside Linux under Node, pinned to CPUs 0, 2, 4 and 6. See the browser comparison below for the same compiler.

The local workbench records the fixtures, exact host snapshots, guest runner and raw counter files in /home/me/lowland-mmu/compiler. From the workbench root, run `python3 compiler/compare.py` for the paired command and counter observations, `python3 compiler/tlb-report.py` for the replacement policies and `python3 compiler/rings.py` for the dependent-chain controls. See [the broader MMU report](mmu.md) for the Linux architecture, browser runs and other workload controls.

## File mappings on ordinary software

A separate LLVM 22.1.8 build against the MMU SDK produced a working llvm-ar without the old heap adapter or a patch to MemoryBuffer. It used the existing C++ thread-exit shim. On four guest CPUs the tool created a 540,630-byte archive from three LLVM object files. Its SHA-256 matched native llvm-ar on the same inputs. Listing and extracting it passed byte comparisons. A diagnostic host saw five read-only private file mappings. Three covered the inputs of 106,022, 187,774 and 192,680 bytes. Two covered the resulting archive.

The same guest ripgrep 15.2.0 executable searched the same resident 64 MiB file with --mmap and --no-mmap. A separate trace confirmed that ripgrep selected each requested strategy. Each invocation found 32,768 matches. The stock executable uses the distro's patch disabling file mapping. Each arm used a compiled module cache spanning sibling Workers. Results are P50/P90/maximum milliseconds across three boots with two warmups and ten recorded launches per boot, one vCPU.

| Search | NOMMU buffered | MMU buffered | MMU mapped |
| --- | ---: | ---: | ---: |
| Fixed | 36.47 / 38.75 / 40.97 | 59.85 / 61.31 / 62.49 | 45.07 / 46.69 / 50.01 |
| Regex | 38.13 / 40.73 / 41.73 | 64.29 / 66.16 / 69.22 | 50.22 / 52.07 / 52.71 |

The old secondary policy took 60.70 ms and 73.49 ms at the median on the mapped searches. Eliminating that policy materially changes which search strategy wins. With direct replacement, mmap reduces elapsed time by 25% for fixed strings and 22% for regex against buffered I/O within the same MMU guest. Neither case catches stock yet.

The same revision's BusyBox P50/P90/maximum in milliseconds was 641.08/653.29/662.10 for grep, 257.51/263.94/289.57 for wc, 71.94/74.01/80.62 for sort, 25.30/26.32/27.80 for gunzip and 76.67/86.17/89.80 for the shell pipeline. These measurements used a live BusyBox ancestor, three warmups and ten launches in each of three boots. The change mattered much more to Clang and mapped ripgrep.

## Browser compiles

On Linux x86-64, each browser booted both kernels with four vCPUs. Each boot ran five hello builds, four syntax checks and one full compile of sqlite3.i, in that order. This uses the same legacy compiler adapter and sibling cache described above. The first hello includes transforming and compiling the compiler itself. The warm hello column gives the median of the next four. One full compile per cell is insufficient to estimate tail latency. Both object hashes matched across all six boots. Linux WebKit makes no prediction about Safari on Apple silicon.

| Engine | Cold hello, stock / MMU (ms) | Warm hello, stock / MMU (ms) | SQLite -O2, stock / MMU (s) | Ratio |
| --- | ---: | ---: | ---: | ---: |
| Chromium 156 | 336 / 3,634 | 68 / 95 | 13.78 / 35.62 | 2.59× |
| Firefox 157 | 457 / 8,405 | 76 / 85 | 16.36 / 66.70 | 4.08× |
| WebKit 27.2 | 359 / 4,370 | 83 / 125 | 15.50 / 50.45 | 3.26× |

Only 55–67 ms of each SQLite run elapsed before posix_spawn returned. Improving Worker startup alone cannot close the gap. On a separate Node rewrite-only test, reusing scratch buffers and avoiding helper allocations cut the median from 3.56 to 2.33 s and peak process RSS from 1,722,664 to 1,418,268 KiB across three fresh processes. The transformed Clang output was byte-identical. Run compiler/browser-compile followed by python3 compiler/browser-summary.py in the workbench. The driver skips completed logs.

## Polling and frame lifetime

Switching from the bounded checks to loop, tail-call and bulk checks took the two warm single-vCPU SQLite builds from 29.41 and 28.99 s to 25.43 and 24.01 s. Stock took 13.17 and 12.70 s. For a six-command syntax-only screen, bounded polling took 982 ms at the median, loop checks took 756 ms, and disabling polling took 712 ms. The latter two are controls. The kernel needs cooperation to retire mappings safely even if the user never asks for asynchronous signals. A short loop invoking a tree of 131,072 leaf calls between backedges delayed concurrent MAP_FIXED by 945–1,022 ms in the loop-only control. Keep call coverage.

The arch/wasm invalidator now marks the low bit of the exact active mm and epoch, then waits on that word. A reader leaving user mode clears it and wakes any waiters. The previous cpu_relax waited on an unrelated interrupt word with a 100 µs timeout. The kernel still requires the old interval to end before reusing a page. A timeout never grants permission. Three four-vCPU boots per arm alternated between two pages of one memfd while another Worker wrote through the same virtual address. The 1,296 checks verified the retired alias and progress through the live alias.

| Work between stores | Previous P50/P90/max (µs) | Targeted wake P50/P90/max (µs) |
| --- | ---: | ---: |
| Tight writer | 160 / 160 / 280 | 65 / 80 / 280 |
| 8,192 leaves | 160 / 160 / 255 | 15 / 20 / 90 |
| 131,072 leaves | 165 / 170 / 175 | 20 / 30 / 40 |

The two-writer remap and signal tests also passed in all three Linux browsers with four guest CPUs. These tests exercise ordinary scheduling. They do not prove the invalidation protocol under every interleaving. See compiler/retire/README.md in the workbench for the commands and controls.

## Warm browser distributions and hardware counters

Each browser and kernel pair ran three fresh boots. Each boot loaded the compiler with a version query, warmed up with three syntax checks and recorded ten more. The fixture runs clang -fsyntax-only sqlite3.i through a new guest process each time. Order reversed in the second round. Values are nearest-rank P50 / P90 / maximum milliseconds for 30 observations. The final column is median time from before posix_spawn to its return. This is a whole command with a cached compiler. It exercises the compiler frontend without code generation or linking.

| Linux browser | NOMMU | MMU | P50 ratio | Spawn, stock / MMU |
| --- | ---: | ---: | ---: | ---: |
| Chromium 156 | 431 / 457 / 481 | 1,042 / 1,084 / 1,146 | 2.42× | 60 / 56 |
| Firefox 157 | 574 / 597 / 607 | 2,670 / 2,876 / 3,069 | 4.65× | 64 / 62 |
| WebKit 27.2 | 422 / 437 / 503 | 1,711 / 1,852 / 1,964 | 4.06× | 67 / 65 |

The extra latency persists through the tenth process. P90 is within 9% of the MMU median in each engine. A small tail relative to the median does not make that median acceptable.

Separate perf stat runs counted ten warm commands each, from the final warmup console marker through the last command marker. Events cover user-mode activity in the browser process tree, including background compilation. Each pair below reads stock / MMU. Counts are per command, averaged over the window. L1i is ICACHE_DATA.STALLS, iTLB is ITLB_MISSES.WALK_ACTIVE, and load-bound is EXE_ACTIVITY.BOUND_ON_LOADS. Each is divided by cycles. These fractions can overlap. The additional L1 data miss event reported zero in several windows and is excluded.

| Engine | Instructions (billions) | Instructions/cycle | L1i | iTLB | Load-bound | Branch misses (millions) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium | 3.95 / 15.23 | 1.73 / 2.19 | 19.6 / 22.2% | 1.9 / 2.5% | 21.2 / 19.3% | 9.73 / 21.45 |
| Firefox | 4.41 / 13.11 | 1.45 / 0.87 | 23.6 / 43.4% | 2.7 / 7.3% | 23.3 / 24.2% | 11.49 / 21.88 |
| WebKit | 4.49 / 12.83 | 1.75 / 1.33 | 18.3 / 30.8% | 2.0 / 3.0% | 21.4 / 21.3% | 12.65 / 31.11 |

The same transformed compiler retired more instructions on Chromium than on Firefox, yet ran faster. Firefox and WebKit saw substantial increases in instruction-cache stalls. The fraction bound on loads barely moved. Absolute load-bound cycles still increased. The counters support prioritizing code size and work per hit over changes to page placement. They cannot assign individual stall cycles to a particular instruction.

## Reproducing the workloads

The extended scripts/bench-busybox.js takes --rg with fixed-read, fixed-mmap, regex-read and regex-mmap. For Clang use --clang with the guest executable, --config with its wasm32-unknown-linux-musl.cfg, --input with the preprocessed SQLite file and --reference with an object generated by the matching SDK. Select parse and compile explicitly. Rebuild scripts/bench-busybox.c for the guest libc first. The object check runs outside timing. An omitted driver config changed target features and the comparison caught the difference. The harness records spawn and total command times separately for Clang.

The benchmark harness uses whichever host it receives. The experimental MMU branch host has a smaller, lineage-local cache. Repeating a large compiler there includes reloading costs. To reproduce the measurements here, use the matched ccstock and ccv5 host snapshots described in the local workbench. The legacy heap adapter is specific to those older prebuilt tools.

## Rebuilt compiler, linker and archiver

Clang, lld and llvm-ar 22.1.8 now run on the ordinary MMU transformer, with the experimental sibling cache. The SDK build targets wasm32-unknown-linux-musl. It keeps LLVM's normal input-file mapping path and uses the existing C++ thread-exit shim. It has no compiler instrumentation pass and requires no heap adapter. Building the compiler itself at -O1 reduces build time. Its absolute timings are unsuitable for a direct ratio to the legacy -O3 compiler.

Clang produced the same hello.o as the previous build. The rebuilt linker privately mapped three inputs, mapped its output shared and writable, and produced a 6,744-byte program that printed hello, world. Clang privately mapped the full 9,282,866-byte SQLite source and passed syntax checking using the MMU SDK headers.

Node, Chromium, Firefox and WebKit each configured zlib 1.3.1 with --static, ran make -j4, deleted and relinked example, and passed its compression and decompression checks. There were 39 Clang starts per run. All four builds produced identical SHA-256 digests for libz.a and example. The Node trace recorded 62 file mappings across the build, including 14 shared writable mappings. This verifies ordinary file-backed tool use on guest ramfs. It does not exercise persistent storage. The workbench's compiler/plan/README.md records the source, build, checksums and rerun commands.

## Code layout across engines

A separate ten-command hardware counter screen used the same legacy compiler and MMU kernel. These are medians in seconds, with millions of retired branch misses per command in parentheses. Each arm used one boot. The two if layouts encode exactly the same check and permissions. Both replace the nested blocks and br_if with a single if/else and carry a hint favoring the hit. The smaller module is 309,290,904 bytes versus 335,227,666 bytes.

| Layout | Chromium | Firefox | WebKit |
| --- | ---: | ---: | ---: |
| Current br_if | 1.03 (21) | 2.93 (22) | 1.72 (31) |
| Miss in then arm | 1.00 (21) | 3.55 (97) | 1.74 (30) |
| Hit in then arm | 0.99 (21) | 2.58 (21) | 2.48 (100) |

The engines disagree about which layout to favor. The miss counts include all browser and JIT work in the window. They cannot identify the mispredicted instruction. Keeping the current br_if avoids both observed regressions. All six variants in the separate shape screen passed 216 remap checks each.

Moving every scalar operation to a checked helper reduced Firefox L1i stall cycles from 43.4% to 37.8%, but the command still took 2.85 s. In WebKit the share fell from 30.8% to 24.3% while time increased from 1.72 to 1.91 s. Keeping loads inline and moving only stores to helpers took 1.56 s in WebKit and 3.16 s in Firefox. Smaller code alone does not compensate for the extra calls.

## What an always-passing guard costs

These are separate controls for the legacy compiler using its own linear memory, running the same SQLite syntax check. The raw control goes through the same module round trip. Each cell shows P50 / P90 in milliseconds over ten launches after three warmups in a single boot. All three controls instrument ordinary scalar accesses only. The range check traps above a fixed limit. The shadow check traps on a nonzero per-page entry. The addend check tests validity and adds a loaded displacement. Every check passes and every displacement is zero.

| Control | Chromium | Firefox | WebKit |
| --- | ---: | ---: | ---: |
| Raw | 413 / 427 | 588 / 602 | 400 / 416 |
| Below 1 GiB | 485 / 506 | 1,036 / 1,066 | 497 / 506 |
| Permission shadow | 578 / 592 | 1,127 / 1,197 | 673 / 692 |
| Checked addend | 599 / 620 | 1,433 / 1,475 | 793 / 834 |

The simple guard leaves the data address unchanged. Even with perfect outcomes it increased median time by 17–76%. Predictability alone does not make a per-access comparison free. The controls omit page splitting, Linux permission changes, fault service and shootdowns. They cannot enforce the single-memory contract.

## Running the rebuilt tools

The rebuilt compiler produced a 1,295,411-byte SQLite object identical to the SDK reference with both private mapping and a forced fallback to pread64. The fallback host returns ENODEV only on read-only file mappings of the input lengths. An independent trace verified that the fallback read each entire input in one call. Both timed hosts have the same JavaScript syscall wrapper. One warm -O2 compile of sqlite3.i took 32.12 s mapped and 33.28 s buffered. There is only one observation per path for this full compile.

These are three rounds of the same joint suite using the rebuilt tools, unwrapped syscalls and the experimental sibling cache on Node. Times are milliseconds in run order. Each row's setup and verification are excluded. Round zero starts with a cold compiler and progressively warms the tools. Subsequent rounds rotate the command order.

| Command | First round | Second | Third |
| --- | ---: | ---: | ---: |
| Compile hello.c | 3,098 | 57 | 57 |
| zlib configure --static | 4,200 | 1,970 | 1,968 |
| make -j1 | 7,018 | 4,534 | 4,262 |
| make -j4 | 2,296 | 1,779 | 1,707 |
| Relink example | 150 | 148 | 146 |

The configure step includes many short processes. Each timed build starts from fresh sources and an untimed configure. The link check runs example. With only two later rounds these results describe feasibility and warmup. They cannot establish tail latency or isolate the cost of translation against the older compiler.

The ordinary branch host also passed the checked small compile, built and ran hello and syntax-checked SQLite. These correctness checks used the unmodified cache on efficiency cores. The large guest toolchain needs no special loader support to run.

### Alternating the source input path

Four Linux boots each ran the same command on sqlite3.c, alternating the input descriptor in groups of four. An inherited /dev/null on fd 3 moves the source from fd 3 to 4. The same host wrapper denies only the source mapping on one of those descriptors. The sequence of denied descriptors was 3, 4, 4, 3 across boots. The recorded mapping results and command status matched on every launch. Discard the first group per boot. P50 / P90 / maximum below are milliseconds.

| Input path | All four boots, 64 per path | Repeat pair, 32 per path |
| --- | ---: | ---: |
| Private file map | 1,197 / 1,287 / 1,550 | 1,196 / 1,243 / 1,285 |
| Single pread64 | 1,193 / 1,296 / 1,363 | 1,181 / 1,218 / 1,246 |

The first boot overlapped another correctness run on efficiency cores. The repeat pair ran without it. Mapping won 10 of 32 four-launch blocks overall and 4 of 16 in the repeat pair. The median difference of within-block means was 7.3 ms slower mapped overall and 9.0 ms slower in the repeat pair. This is a warm ramfs input. It provides no evidence that avoiding the buffered copy offsets the cost of translation. The test does not measure savings from multiple processes mapping the same file concurrently.

## First launch on the ordinary host

The load-time encoder now writes single bytes without creating an argument list, copies short spans directly and memoizes repeated scalar sequences within one module. Each key includes the opcode, original memarg offset and first temporary index. Stores are eligible only in the first spill slot. The helper numbers are local to the module. The cached branch-hint position is relative to the start of the sequence. No guest address or page result enters the encoding cache.

The emitted binaries matched SHA-256 against the previous encoder for BusyBox, the timer, grep, SQLite, a pointer benchmark, llvm-ar, ripgrep, make, lld and Clang. The comparison validated every generated module. Both TypeScript checks and all 83 kernel host tests passed, including repeated stores across functions with different spill types.

Node, four guest CPUs, ten paired fresh boots with alternating order. The first guest command compiled hello.c with the rebuilt MMU-native Clang and the ordinary host. The kernel boot is excluded. The version of the host before the change and the new host both produced the same 541-byte reference object on every run. Times are nearest-rank P50 / P90 / maximum milliseconds for each interval independently.

| Interval | Before | After |
| --- | ---: | ---: |
| Whole command | 3,177 / 3,354 / 3,472 | 2,690 / 2,762 / 2,815 |
| Through spawn return | 2,517 / 2,703 / 2,764 | 2,024 / 2,060 / 2,148 |
| Spawn return through exit | 657 / 672 / 708 | 659 / 694 / 715 |

All ten pairs improved. Median paired savings were 494 ms, with a range of 440–656 ms. The improvement is in image preparation. It leaves the per-access machine code unchanged. The ordinary cache cannot keep a 64.64 MB compiler between sibling launches. The separate warm measurements rely on a larger benchmark cache.

See [the optimizer design and bounded experiments](mmu-optimizer.md) for the remaining warm cost, including both Node and Firefox hardware counters.
