# Handover: make busy loops killable

**Goal.** A guest program that loops without system calls can be killed and shares its CPU. The kernel half is linux#169 and the host half distro#697. They must merge together.

**State, 25 December 2026, 16:40 UTC.** Both are rebased. **Neither rebased commit is on its PR yet.** Run 3, the three browser suites and the C cases, is running on Tom's lava. Each PR needs one push after it passes.

| | On the PR now | To push | On base |
|---|---|---|---|
| tombl/linux#169, draft | 510c97b91432, conflicts | 6f199a7302d2, branch `integration/interrupt-user-mode-73007266`, CI green | `wasm` 73007266fbf7 |
| tombl/distro#697, draft | c36230b336a4, conflicts | 49c9f86f7fd2, branch `backup/697-49c9f86` | main 9cfe8f278cd4 |
| C cases, no PR | | 12bb23734c59, branch `tests/interrupt-user-mode-49c9f86` | 49c9f86f7fd2 |

`wasm` (e5b03b48b608) and main (2d78b2e2e68d) have moved since. Both commits still merged without conflicts at 16:40; the combination is untested.

## Decisions
- Tom: merging is his. No new Nix packages, checks or shell tests. Prefer logic in the kernel, and name each import a PR adds or removes. Never poll with sleep.
- Lowland: no new C programs or test disks in #697, so its tests use BusyBox loops, and the C cases wait on their branch for distro#691. Both PRs stay drafts until Lowland has read them. linux#163 with distro#608 lands later.
- Mine: leave the two-thread slowdown in Node alone, because V8 causes it. Merge the older "while another CPU is free" changelog entry into this one. Name linux#151 in #697, whose pin brings it in.

## Left, in order
1. Read run 3. If something fails, fix it before any push.
2. Fill in `FILL IN FROM RUN 3` in `handover/pr-linux-169.md` and `handover/pr-distro-697.md`. If main pins linux#151 by then, drop it from #697's description and changelog. Check that nobody edited the PRs' descriptions.
3. Push each PR once and update its description (commands below).
4. When CI is green, send the coordinator both heads and the results of the three browser suites.
5. After #169 merges, change #697's pin to its commit on `wasm`.

## Traps
- #169's kernel doesn't boot without #697's host code, and the reverse.
- Branch `runtime/machine-values` replaces `machine.closed` with `machine.exited`. Whichever lands second keeps the map of workers in `boot.ts`, and checks that the machine still runs before it completes a wait.
- linux#163's limit on sleeps must also cover the interrupt workers here. linux#102 conflicts in four files.
- tombl/linux runs CI on every branch push; tombl/distro only on main, tags and PRs.
- GitHub answers 429 to repeated archive downloads. `handover/khash.sh` computes the pin's hash locally.
- A shell's background jobs ignore SIGINT, so a test can't use `kill -INT` on one.
- WebKit pages sometimes hang: 1 of 72 on main, 1 of 72 with this change. The linux#163 thread owns that. gdb stacks of a hung and a healthy page are in `handover/logs`; that thread was told the healthy one wasn't saved.
- The scripts expect `/home/user/workspace/{repo,main,repos/linux}` and `.amp/in/orb-backup`. Change those paths first.

## Commands
```sh
# tombl/linux checkout
git fetch origin && git push --force-with-lease=fix/interrupt-user-mode:510c97b91432eb3f76ab0ac1dd4ff09feaf18873 \
  origin 6f199a7302d267bdc001cfe6c1bb6a21f391e247:refs/heads/fix/interrupt-user-mode
gh pr edit 169 -R tombl/linux --body-file handover/pr-linux-169.md
# tombl/distro checkout
git fetch origin && git push --force-with-lease=fix/interrupt-user-mode:c36230b336a4c0a32b9fa9017b71739666cbeaee \
  origin 49c9f86f7fd2ea04bb5fe3b037833994c839ec20:refs/heads/fix/interrupt-user-mode
gh pr edit 697 -R tombl/distro --body-file handover/pr-distro-697.md
# One browser suite with the C cases, on 12bb237
nix build --accept-flake-config --max-jobs 1 --no-link -L .#checks.x86_64-linux.browser-tests-check-webkit
```

`handover/repro` has the reproducers and benchmarks, `handover/logs` the raw results, and `handover/old` earlier notes and texts. Superseded commits are parents of this branch's head, and of tombl/linux `backup/interrupt-user-mode-history`.
