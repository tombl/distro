# Private fork on Lowland MMU Linux

Local Node proof in /home/me/lowland-mmu/fork. Work stays outside the shared
source trees. Rerun the most complete test here with:

```sh
./build libc && ./run 2
taskset -c 0-3 ./run-all
python3 report.py
```

The scripts expect ../mmucc, ../mmu-busybox, ../smp-pkg, WABT 1.0.41, Python 3,
Node 26.15 and GNU cpio. The version and the untouched smp-pkg kernel hash are
in results.txt. Each boot uses BusyBox as PID 1 to launch /guest with an
argument and report the exit status. After the counterbalanced timing run,
the libc test grew a fifth captured frame in main. Its log is in
logs/libc-2.log. Benchmark source is independent of the libc fixture.

## What works

- libc.c includes a single-threaded fork wrapper around the private intrinsic.
  The live caller chain at the split is main → run → middle → leaf → fork.
  Both processes resume real C main with checked argc/argv and distinct PIDs.
  The child returns 27, the parent checks that status with waitpid and exits
  zero. Each performs a pending store through a suspended caller's stack
  pointer. The parent sees its own private mapping and TLS values after
  reaping its child. Shared anonymous counters show exactly one execution
  before the split and two after it. Real linked musl pthread_atfork callbacks,
  signal blocking/restoration, __post_Fork and raise(SIGUSR1) are exercised.
  This fixture uses --no-wasm-opt so ordinary noncapturing helpers stay
  separate from fork. The default optimizer otherwise inlines branches beyond
  the accepted instruction subset.
- The lighter demo and tree variants deliberately define run as the process
  root. The latter forks again while resuming the original call chain.
  Four real Linux PIDs check all four paths, independent COW and private TLS.
  Logs include 1, 2 and 4 vCPUs. No JS frame storage or JS memory snapshot.
- bench uses an indirect recursive C function with live stack locals, up to
  65 frames, and a separate coordinator. Each call to run is a root.
  The parent goes on to the next iteration. The child exits from the root.

## Mechanism

transform.py is a narrow WAT proof based on the earlier lab/fork/postlink.mjs.
It runs on an already linked C executable. A private tag unwinds only at fork.
Per-call try_table catch_ref saves the pending operand prefix and live i32
locals via push, then throw_ref continues the unwind. Unrelated libc code
is unchanged. The kernel's existing MMU loader transforms the resulting
ordinary Wasm module, including all continuation memory accesses.

At the outer catch, fork_now records virtual SP and TLS, then spawn publishes
the new frame queue ahead of any unconsumed tail and invokes SYS_clone with
SIGCHLD and no CLONE_VM. On the parent path the syscall result feeds the
first saved frame. The new Worker starts at child_restore via the executable's
ordinary function table, restores SP and TLS and supplies zero. The process
images share Linux COW pages until a write. Each continuation consumes its
callee's return value. Re-forking during resume creates a new prefix and
retains the old tail. One extra module-private funcref table maps site IDs to
resumers. Each function has one cold body with nested multi-result blocks,
so later suffixes are shared. Ordinary execution has no resume-mode polling.

## Measurements

results.txt reports direct/private clone versus cold capture, on 1 vCPU.
Within each of four fresh boots per variant, 21 timed batches of 10,000
nonforking calls follow five warmups at each depth. Four warmup forks precede
41 timed splits per depth. Percentiles pool 84 batches or 164 splits per row.
The order was direct/capture/capture/direct/capture/direct/direct/capture.
No-fork values are batch mean nanoseconds per entire recursive call, including
a disabled probe. Cold values are microseconds from a timer immediately before
the intrinsic to the parent return at the leaf, the first child timestamp,
and completion of waitpid. The direct child's entry immediately timestamps
and exits, making that path a lower bound on the work. Both controls use
the same VM, guest MMU and timer. These synthetic control-flow measurements
cannot establish overhead on an arbitrary program.

At 65 frames the measured no-fork p50/p90 in ns was 1573/1674 direct and
1636/1700 with EH. Parent return was 200/470 µs direct and 255/2130 µs with
EH. Worst parent latencies were 27.625 and 34.49 ms. Through waitpid the
p50/p90 was 19.60/27.74 ms and 25.09/31.425 ms. At 17 frames the median
through waitpid reversed direction. Host contention was substantial.
Earlier single-boot logs bench-direct.log and bench-capture.log had total
medians around 13.5 ms, so do not infer a precise Worker overhead from this.
The two matched benchmark images in logs are 22,458 and 22,860 bytes before
MMU transformation. Both already link the support runtime.

## Boundaries

This proves a control mechanism, not a generally usable libc fork. The proof
accepts straight-line i32 code and one known indirect recursive call type.
Generalization needs typed control-flow liveness, loops, real indirect call
analysis, EH cleanup/catch-all exclusions, setjmp/longjmp, mutable globals
and table state, references and reentrant calls. Fixed private scratch has
256 frames and 16 words each. Overflow traps. A real implementation needs
per-thread growable reserved storage, clean failure semantics and musl's
full multithreaded atfork locking. There is no browser timing here.
