# Real fork() on NOMMU, by unwinding with wasm exceptions

Local experiment, 2026-12-22. Nothing pushed. Feasibility argument written beforehand: JUDGEMENT.md.

## What it does
`tool/` (forkify, ~650 lines of Rust) rewrites a linked wasm executable. No kernel, host or compiler change.
* Live copy of each function that can be on the stack at a fork: one `try_table` around the body. A fork throws; each frame saves its
  live locals below the C stack pointer and rethrows. Optimised code has no fork logic on the normal path.
* Resume copy (`resume.X`): reloads a frame and continues from the suspended call. Used by the parent and the child after a fork.
* The child is an ordinary clone(); the kernel already copies memory.
`lib/` is musl's own fork.c/_Fork.c/vfork.c/daemon.c with the wasm guard off.

## Ports
bash: 8 of 10 wasm patches gone (1,965 lines) plus 56 lines of C shims. git: the 438-line posix_spawn patch gone; one rename in three files makes
start_async() a process (upstream's own path), because the kernel refuses to fork with another thread running. Package edits: `distro/` worktree (staged).

## Checks (final tool)
* t/: 5 stress programs, Node and Chromium, Firefox, WebKit: 20/20.
* distro VM tests bash-check-{smoke,repo-script,interactive}, git-check-{workflow,packing,remote}: 6/6.
* Real workloads in the 3 browsers (configure, $(..), git log/repack/commit/clone): all complete.

## Results
Raw rows: bench/out/*. `python3 bench/sum.py FILE` prints them (base* = the same baseline measured again; that is the noise).
base = today's patched ports, new = this. p425 host, 1 guest CPU, user-mode counters on P-cores, workstation at load ~60.
* d1, c5, c6: warm, second half of the iterations. c8: first run (`bench/cold.py`). c9: first run with the resume copies left out.
* c1-c4, c7: earlier tool versions. bench/out/wall.jsonl: wall times, only from idle cores (may be incomplete).

## Rerun
    . env.sh; $FORKIFY bin/git.raw bin/git.new; bash bench/mk.sh new git
    CPUS=1 [ENGINE=firefox] bench/stat.sh git new glog 40 0,1      # counters
    node bench/browser.mjs webkit gclone 1 2 git.new.cpio          # one browser run
    python3 split.py bin/bash.new                                  # V8 machine code, in-line / out-of-line

## Limits
* fork() while another thread runs: refused by the kernel (by design).
* fork() inside a signal handler, or below a frame the tool did not see: traps.
* Block parameters, call_ref, legacy EH, and exception tags with a payload other than one i32: rejected or trapped, not miscompiled silently.
