# Handover: speed PRs (25 Dec 2026, 16:50 UTC)

**Goal:** finish linux#102 and `lowland/sparse-forks`. Every other speed item gets its own thread; start none of them unasked.

| What | Head | State |
|---|---|---|
| linux#102, timer thread | `01625166d682`, on `wasm` 73007266fbf7 | Ready mark set, CI green, merges cleanly with `wasm` 2dc59bc784d3. Needs lava run 4 and **Tom's yes** |
| `lowland/sparse-forks` (distro, no PR) | `80ced0db`, on main 9cfe8f27 | Merges cleanly with main. Needs lava run 5 |
| Old drafts: distro#565 #572 #576 #578 #579 #585 #586, linux#101 #142, busybox#9 | unchanged | Close none yet. distro ones wait for distro#691 |

## Open questions for Tom
1. **linux#102:** may about 1 in 220 of a busy program's 10 ms timers come over 1 ms late (1 in 1,300 today), for system calls that cost 30–70% less? The host sometimes wakes the timer thread late; no deadline is lost. I would accept it. Tables are in the PR.
2. **Fork memory:** may faster forks use more memory? This is **`proc/faster-start` (712f912f, no PR), not sparse-forks**. An ended fork's worker waits up to 100 ms for the same shell's next fork. Node's peak with 24 forking shells goes from 1,022 to 1,242 MB; idle stays at 515. Loops of subshells get 19–47% faster, real scripts 2–13%. No cap on waiting workers is built, and browser memory was never measured. The "Faster process start" thread measured this, not me, and its scripts are not here.

## Decided
- **Tom:** only he merges; PRs start from trunk; a kernel pin and its host half share one PR; no long builds or polling in Amp VMs.
- **Lowland:** keep linux#102 (linux#106 makes small calls 23–32% slower without it) but hold it for run 4 and Tom; build sparse forks as the only step of my speed plan; only Lowland changes ready marks; ask before pushing to a ready PR. My one approved push to linux#102 is used.
- **Me:** no browser test for sparse-forks' WebKit protection, because I found none that fails without it. The protection (`keep_memory`) stays.

## Left, in order
1. Read runs 4 and 5. Run 4 covers what I stopped after 25 basic-init checks; the same patch passed the full set on 1924d3a0aac8. Then update "Tests" in linux#102.
2. Run 5 green: open the sparse-forks PR as a draft. Numbers: `handover/clock/fork-results.log`. In Node, 20 waiting subshells took 547 MB [529–547] on main and 220 MB [210–220] with the branch, but that is 2 boots on an older main, and its log was not kept.
3. Tom says yes: Lowland merges linux#102 through him, then distro needs a pin. linux#169 will conflict with it.
4. After distro#691 is final: check whether #578 and #579 are still needed.

## Files
`handover/bench102`: linux#102's benchmark and raw results. `first/` is `wasm` 1924d3a0aac8 (programs, memory, timers); the top level is 396bee589df8 (calls, timers); `trace.jsonl` is the traced kernel. `handover/clock`: clock, fork and linux#91 scripts. `handover/logs.tar.gz`: all logs. `handover/patches`: the tracing kernel, a local-kernel pin, and an unverified fix for a flaky exec-cache test on the old base. Kernels are not included; rebuild them from the commits.
Unverified rebases onto the old `nix-free/cutover`, now probably obsolete: `backup/speed-old-{bench,keep-compiled,scan-pages,workers-collect}` (#565; #578 and #579; #576; #585).

## Commands
Scripts have `/home/user/workspace/...` paths: change `D`, `B` and the `cd` lines first. `D` is `handover/bench102`.
```sh
# tables from the raw results (gunzip the .jsonl.gz files first; run in $D)
node tables.mjs calls; node tables.mjs timer; node latetable.mjs late.jsonl   # `work`: copy first/results.jsonl here
# guest programs and disk, from a distro checkout
nix develop .#sdk -c sh -c "\$CC -O2 -o $D/bench $D/bench.c && \$CC -O2 -o $D/noop $D/noop.c"
nix build --impure --expr "import $D/image.nix { dir = \"git+file://$PWD\"; programs = /. + \"$D\"; }" -o ../bench-image
bash $D/round2.sh             # builds both kernels, then times all engines; set the commit prefixes in REV
node $D/wake.mjs 5000; node $D/notify.mjs 5000    # late wake-ups without Linux
# forks, inside `nix develop .#checks.x86_64-linux.browser-tests-check-<engine>`; Node uses chromium's
node $B/fork.mjs <engine> fork base new new base; node $B/fork.mjs node mem base new new base
```

## Traps
- Run timings alone, and check `uname -v`: `run.mjs` stops if the kernel is not the one it expects.
- Late timers come in clumps, 0 to 24 per boot. Compare many boots.
- `nix` 2.36.0 can crash while collecting garbage after a test has passed. Look for "vm test passed", then rerun.
- `wasm` since linux#132 needs a host with distro#564 (`get_wall_msec`).
- `worker.base.js` and `worker.new.js` must come from the same main as the rest of `dist`. `irq.mjs` needs a host from before distro#700.
- A script that dies leaves `node server.js` running and holds the output pipe open.
