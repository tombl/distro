# Workload benchmark

Times what people do with a machine, each against the same thing on native
Linux, and says where the time went. The microbenchmarks in the directories
beside this one are for working on one part; this is for choosing which part.

```sh
pnpm artifacts && pnpm --filter=lowland build    # once, from the root
cd packages/lowland
node bench/workloads/run.ts --rounds 3 --cpus 0-11 \
  --chromium "$PLAYWRIGHT_BROWSERS_PATH" --profile --out results
```

It is not a check: timing a shared machine is noise. The load, the number of
runs and the spread are in each summary.

`run.ts` starts each guest in a process of its own, alternating with native
turns. It writes `raw.jsonl`, `summary.md` and, with `--profile`, a
`breakdown.md`. It refuses to measure a kernel other than the pinned one, or
JavaScript older than `src/`.

## Both sides

- The guest has four virtual CPUs and runs from an uncompressed EROFS image
  beneath an overlay, and works in `/work`, a tmpfs.
- Native is a `bwrap` sandbox on the host's kernel, with static BusyBox, GNU
  make, Git and apk, and a tmpfs. Its Clang is this repository's own, with the
  guest's sysroot, so both sides compile the same code for the same target.
- Boot is compared with a KVM virtual machine (QEMU's `microvm`) that boots to
  a BusyBox shell from an initramfs, so it mounts no disk.
- Times are taken by `bench.c` in the guest, from spawn to exit. Requests are
  timed by the page.
- "First run" is the first in a boot, when the engine has yet to compile the
  programs. The other column is what repeating it costs.

## Reading a breakdown

`perf` records when every thread of the page and its workers starts and stops
running. Nothing in a workload waits for the outside, so time in which no
thread ran is time a wakeup took: that number is exact. The rest is split by
sampling 2,000 times a second, so a share under 1% is a guess, and a function
the compiler inlined counts as its caller. Samples miss the host's kernel, which
gets what they leave of the time threads ran.

Profiling slows starting processes, because V8 writes every function's name.
Use a breakdown's shares, never its times.

Kernel functions are grouped by the file that defines them, so set
`LINUX_SOURCE` to a checkout of the pinned kernel; without it they are all
"other kernel". "Code without a name" is a worker's own JavaScript, or a program
that the page's isolate never held. V8 sometimes aborts under the profiler in
workloads that start thousands of processes. The rest carry on without them, and
`--rounds 0 --only xz-configure --profile` tries one again.

`node bench/workloads/rank.ts results` ranks the subsystems by what a perfect fix
to each could save.
