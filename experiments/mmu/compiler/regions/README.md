# Final bounded guard-sharing comparison

Work in `/home/me/lowland-mmu` on the workstation. Every source change and measurement is local. The [design and decision](../../distro/docs/mmu-optimizer.md) describe the hypotheses and final results. This workbench contains the research passes, the harness, the exact compiler and host snapshots and the raw results. The ordinary distro host retains its simple checked lowering.

## Experiments

- `rbase`, `rfields` and `rpair` use the rebuilt MMU toolchain and branch encoder for correctness checks. The package's generated v7 host is the one from local distro commit ecd2db130.
- `lrbase`, `lrfields` and `lrpair` use the earlier `ccv5` research host. The extra l denotes the legacy heap adapter. This lets us run the very same executable on `ccstock` with NOMMU. CPU times are comparable within this group. The SDK, make and BusyBox launchers match the guest libc. The experimental cache allows siblings to reuse the large modules. The release cache is smaller.
- [region.js](region.js) is the entire additional optimization. [build.py](build.py) embeds it in the saved transformer and records the number of original scalar sites, guards and exits. Nothing depends on a particular compiler's optimization annotations. No user memory instruction is made directly physical without a check.
- The optimized path tests all rights and extents before any original effect. Failure enters the scalar fallback at the start of the region. The tests exercise hot and cold read/write rights, base reassignment, a tee and operand prefix, conditional exits that must never fault early, a straddling pair, COW and a fault that changes a previous mapping. These are bounded proof-of-concept implementations. They have no independent verifier.

## Replay

The following commands use these local snapshots and the existing compiler filesystem. `images` uses the shared scratch `compiler/fs` and `compiler/init`. Do not run it concurrently with another operation on that scratch image. All timing is pinned to 0,2,4,6 and assumes those cores are free. The run script skips successful arms and keeps complete logs. To rerun a cell, first move its .stat and .log files together to a separate results directory. The result reader rejects partial data and mismatched output digests.

```sh
cd /home/me/lowland-mmu
taskset -pc 16-23 $$
r=compiler/regions
python3 "$r/build.py"
python3 "$r/build.py" --legacy
node "$r/test.mjs"
node "$r/validate.mjs"
"$r/images"
"$r/run"
for mode in ccstock lrpair lrbase lrfields; do "$r/recover-stock" "$mode" || echo "Incomplete $mode"; done
python3 "$r/results.py"
python3 "$r/chart.py" parse
python3 "$r/chart.py" make
```

For each cell the host boots Linux, warms the compiler, enables perf from the guest console marker, times ten processes and disables perf at the ending marker. Parse uses three warmups after querying the version. For zlib, configure once, make ten copies, warm the unchanged original and build a fresh copy per sample. Compare all outputs and execute the linked examples after the measured window. The C timer measures spawn and total latency. The PMU interval includes timer processes, Worker and JIT work, and the shell loop between samples. Counter-enable control is asynchronous with respect to the guest. This is a coarse batch window. The instruction-cache and load-bound events are different, overlapping cycle counts. Counter comparisons apply to the same workload on the same hardware.

After a stalled Firefox build, retain the original .log and .stat and use `compiler/regions/recover-stock ccstock` or `compiler/regions/recover-stock lrpair` as appropriate for five independent boots of two commands each. The script skips a fully successful original cell and all prior attempts. It caps recovery at seven attempts. The shortened batches use a 75-second guest watchdog. The original runs used 360 seconds. Logs from both original stalls are preserved. The preliminary four-command control, recovery-1.log, also stopped progressing and is excluded. It changes only the number of measured and verified copies in the original ramfs. No Worker limit or engine flag changes. The summarizer uses those files only if that full cell failed. It pools wall samples and sums raw events before normalizing. Extra copies of the setup, warmup and verification stay outside each counter window. Initial delays can differ across boots. Keep this qualification in comparisons.

The full-run wrapper reported a trailing shell parse error after the sixteenth END line because I edited its resume logic while it was still open. The loop had already written all sixteen END markers, including the two Firefox failures. The current wrapper passes `bash -n`. Check the individual guest logs, host PMU markers, .stat files and hashes for completeness. The timeout of the four-command pilot came from the outer process, before the guest console could be collected.


## Final sample

Fifteen cells have ten verified commands. The exception is Firefox NOMMU make. Only short-ccstock-5 completed both builds and verification. Six other short boots logged RCU stalls. The two-base arm used short-lrpair-2 through short-lrpair-6. The first timed out before the counter window. The summary correctly reports INCOMPLETE, retains the two observations, and withholds percentiles for this cell. It checks all 152 accepted commands, including executable and archive hashes for 72 builds. The [raw summary](results.json) identifies each accepted window. The [syntax](parse.html) and [make](make.html) charts can switch between wall time and hardware counters.
