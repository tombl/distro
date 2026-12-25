# Polling, reader progress and shootdown on the workstation

The paired test ran 72 replacements in each of three modes per four-vCPU boot. Three boots per kernel, alternating order. The virtual address stays put and alternates between two offsets of a memfd. A writer in another Worker never voluntarily enters the kernel. It stores a marker and increments a progress counter. Modes 1 and 2 then traverse a binary tree of ordinary calls, with 8,192 and 131,072 leaves respectively. A separate alias to each page tests the old frame immediately after mmap returns and checks that the live frame receives fresh stores. Only MAP_FIXED itself is timed. The guest clock reports multiples of five microseconds.

## Result

P50 / P90 / maximum µs on 216 replacements per cell. The primary comparison used the same v4 transform and changed only the arch/wasm kernel. All 1,296 canary checks passed.

| Work per iteration | cpu_relax | wait64 on the marked interval |
| --- | ---: | ---: |
| Short writer | 160 / 160 / 280 | 65 / 80 / 280 |
| 8,192 leaves | 160 / 160 / 255 | 15 / 20 / 90 |
| 131,072 leaves | 165 / 170 / 175 | 20 / 30 / 40 |

The short writer uses atomic operations and does more work between checks of a given poll budget. In the original kernel cpu_relax waited on an IRQ summary with a 100 µs timeout. Releasing a translation interval did not wake that wait. Linux aae0603d10ca instead marks the low bit of the exact owner and epoch, waits on that word and notifies all interested invalidators on release. Epoch and mm remain part of the comparison. A timeout never authorizes frame reuse. There is no per-access change.

A separate control measured six warmup batches, then 20 batches of 50,000 getpid calls in each of three boots per arm. Median / P90 / maximum ns per syscall were 170.8 / 172.0 / 186.2 versus 155.9 / 157.1 / 170.5. Treat this as evidence against a large slow-down from the exchange, without inferring a portable speedup.

## Why keep ordinary calls covered?

The original kernel ran a diagnostic that checked only at loop headers and tail calls, plus the existing bulk checks. It reduced syntax-only time on sqlite3.i from 982 to 756 ms in a six-command one-vCPU screen. Omitting polls entirely in the same screen took 712 ms. The loop-only pair of warm full compiles took 25.43 and 24.01 s, compared with 29.41 and 28.99 s for bounded polling. NOMMU took 13.17 and 12.70 s. Same object in every case. Switching to loop-only checks sends a 4,096-iteration countdown through whole call trees. The 8,192-leaf case took 62.62 ms at the median. The 131,072-leaf case took 0.945–1.022 seconds in four trials, then hit the long-delay stop condition. No stale store was observed. Large-function entry checks alone also missed this short-function tree. Keep a progress guarantee across calls on SMP, even if asynchronous signal delivery becomes optional.

## Replay

Use /home/me/lowland-mmu as working directory. All guest timings are pinned to 0,2,4,6. Build and run scripts from an E-core shell. The original snapshots are models/v4 and models/wake4. The local v5 host generates byte-identical user code and has the wakeup kernel.

- compiler/retire/build creates the reader and RAM image. compiler/retire/paired and compiler/retire/syscalls run the matched kernels. python3 compiler/retire/combine.py reports ranks. Log files are overwritten by the drivers.
- compiler/retire/run tloops tentry exercises the long delay. The experimental snapshots use the load-time rewriter and the normal guest loader. The scripts cut each long mode short after at least four observations if a replacement exceeds 100 ms.
- compiler/browser-check uses the distro Playwright harness for the two-writer and signal regressions. Chromium 156, Firefox 157 and WebKit 27.2 passed on Linux. Browser checks are untimed.
- compiler/pollrepeat ccloops ccv4 ccstock covers matched full compiles. compiler/pollcheck and compiler/pollmodel ccloops cover the smaller one-vCPU comparison. python3 compiler/pollsummary.py summarizes parse runs. The full compile checksums are in the one-repeated logs.
