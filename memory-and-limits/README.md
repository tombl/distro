# Memory and limits: tools and raw results

What is left of the work on linux#112, #116, #146, #160 and #161 and distro#694, #710 and #711, all merged on or before 2026-12-25. Nothing builds or runs these files. I changed the paths in `kb.sh` and `bench.sh` when I saved them and haven't run them since.

## Boot a check on a trial kernel without a Nix kernel build

- `kb.sh <commit>:<name>` builds a kernel with `kbuild.sh`, incrementally, into `/home/user/kb/<name>/`. It needs a linux worktree in `/home/user/kb/src` and a distro checkout in `/home/user/workspace/wt/pin`.
- `runvm.sh <name> <check>...`, run in a distro checkout, boots Nix VM checks on that kernel. `V=1` prints the output, `N` sets how many lines, `T` the timeout in seconds. The kernel and the checkout's host code must fit together.

The C programs were checks of `basic-init`. To run one, copy it to `distro/by-name/basic-init/tests/zz-NAME.c` and add this to the package's checks:

    zz-NAME = installedCheck { name = "zz-NAME"; cpus = 2; };

## C programs and guest scripts

| File | What it does |
|---|---|
| `acct-bench.c` | Costs of counting memory for linux#161. `bench.sh` runs it as `zz-bench` in alternating rounds and `bench.py` prints medians |
| `exec-stale.c` | A 248 MB program that runs a small one, 600 times. Needs `vstale.patch`, which prints wrong counts |
| `limit-combo.c` | linux#160 together with linux#154 (holes) and linux#159 (memfd) |
| `oom-skip.c` | linux#112: hangs without `MMF_OOM_SKIP` |
| `df-test.sh` | `df` from coreutils on an overlay root |
| `top-test.sh` | `top` beside a program that computes |

`tmpfs-size.c`, `tmpfs-holes.c`, `oom-choice.c`, `cpu-time.c` and `holes-append.c` are on the branch `tests/memory-programs`.

## Results

| File | What it holds |
|---|---|
| `bench-results.txt` | Medians for the first table in linux#161. `v_old` counts at ticks only, `v_switch` also when a task leaves its CPU, `v_entry` at every system call |
| `bench-exec-raw.txt` | Every value behind the second table in linux#161: round, kernel, name, value |
| `oom-pick-results.txt` | `oom-choice.c` on `wasm` (`wbase`), with memory counted in the score (`acctpr`), and without (`acctoom`) |
| `holes-first-version.md` | Read costs of the first version of the hole fix, 14209b28d352. That version had a race with appends, and the merged linux#171 differs. `@@SUITE@@` was never filled in |

## Kernel patches, for tests only

| File | Applies to | What it does |
|---|---|---|
| `iucpu.patch` | 951b0a66347c | linux#106 without linux#102, on the branch that interrupts user code |
| `ventry.patch` | linux#161 at 556081376558 | Counts memory at every system call, which nearly doubles `getppid()` |
| `vstale.patch` | linux#161 at 30037d09c211 | Prints when `exec` counts the old program's memory |
| `vstale2.patch` | after `vstale.patch` | Sleeps a tick in `exec`, so that happens every time |

## Kernel branches in tombl/linux

- `backup/cpu-time-on-timer-thread`: linux#106 rebased on linux#102.
- `backup/4k-pages-on-process-memory`: linux#136 on linux#161. **Never built.**
- `proc/own-memory-size`: exact sizes in `/proc/self`, declined.
