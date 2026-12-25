linux#169 and distro#697 get one more rebase and push, once the coordinator says that distro#564 has merged. Everything needed for it is pushed or listed here.

## Merge order

1. linux#161 and linux#132
2. distro#564, which moves the pin once for both
3. the small memory-accounting test PR
4. linux#169 with distro#697, back to back
5. linux#163 with distro#608, later, because Tom changed how it works

Tom merges. the coordinator is .

## Where the work is

| What | Where | Commit |
|---|---|---|
| Kernel half, linux#169 | tombl/linux, the PR's branch, on `wasm` 6ef2b9e4596d | 510c97b91432 |
| Final distro#697 change, on main ea113ba | tombl/distro `backup/697-25ca595` | 25ca59562b3f |
| The C cases, one commit on top of that | tombl/distro `tests/interrupt-user-mode` | b52eea78e923 |
| distro#697 as pushed, out of date | tombl/distro `fix/interrupt-user-mode` | c36230b336a4 |
| Trial of #169 with linux#161 | tombl/linux `trial/161-interrupt-user-mode` | b9d5cf37cce0 |
| Trial of #169 with linux#163, never booted | tombl/linux `trial/91-163-interrupt-user-mode` | |

## Rebasing linux#169

- linux#161 conflicts in two files. The trial branch has a resolution that its author tested in Node.
  - `arch/wasm/kernel/process.c`, `run_user()`: call `wasm_account_user_memory()` before `user_sp` is set and `wasm_enter_user()` runs. After the loop, call it first, then clear `active_siginfo`.
  - `arch/wasm/kernel/signal.c`: keep `asm/globals.h`, `asm/remote_vm.h` and `asm/user_mode.h`.
- linux#132 merges without conflicts, also on top of that trial. Nobody has built or booted it.
- linux#102 conflicts in `irq.c`, `irq.h`, `syscall.c` and `remote_vm.c`. Whichever lands second resolves that.

## Rebasing distro#697

- Start from 25ca595. Expect conflicts in the kernel pin and `CHANGELOG.md`.
- Pin linux#169's new head, and pin its commit on `wasm` once it has merged.
- The host also needs `user.memory_size` from linux#161, unless distro#564 already adds it.
- Branch `runtime/machine-values`  replaces `machine.closed` with `machine.exited`. Whichever lands second keeps the map of workers and checks that the machine still runs before it completes a wait. If #697 is second, its tests use `exited`.
- Add no Nix checks, shell tests, C programs or test disks.

## At the push

- [ ] Run the full Chromium, Firefox and WebKit suites and send the coordinator the results. On 25ca595 only the new tests have run.
- [ ] Rebase `tests/interrupt-user-mode` too, and rerun its cases on the pushed commits.
- [ ] Name that branch in #697's description. For each case, say that it passed, with the date and the exact commits of linux#169, distro#697 and `wasm`.
- [ ] Update the order in both descriptions, and remove the note that #697's branch is out of date.
- [ ] List the interface changes in both descriptions: adds the imports `kernel.worker_id` and `kernel.end_worker`, removes the export `clear_siginfo`.
- [ ] Subscribe to CI for the pushed commits.

## Results so far, 25 December 2026

**New tests, on 25ca595 with kernel 510c97b:** three in Node and two in each browser. All pass. On main ea113ba with kernel be70ec94, all time out.

**C cases, on b52eea7 with kernel 510c97b:** all passed in Chromium, Firefox and WebKit, and in Node (`kill-busy` on 4 CPUs, `busy-cpu` on 1 and 2).

- A process with a spinning thread that is killed, exits or calls exec
- A loop inside a signal handler
- A wait without a system call
- A killed process whose memory another one still uses (not run in WebKit, which can't stop a loop)
- The race between a new thread and the end of its process (100 rounds, 5 in WebKit)

**Full suites, on an earlier version (f200726, not pushed) with 510c97b merged into `wasm` 1924d3a:** guest 135, runner 9, 18 in each browser, and all 81 kernel checks passed. That version had the C programs in the browser suite.

## State at 16:05 UTC, 25 December 2026 (replaces the sections above where they differ)

- Rebased, not yet pushed to the PRs: linux#169 is 6f199a7302d2 on `wasm` 73007266fbf7 (tombl/linux `integration/interrupt-user-mode-73007266`). distro#697 is 49c9f86f7fd2 on main 9cfe8f278cd4 (tombl/distro `backup/697-49c9f86`). C cases: 12bb23734c59 (tombl/distro `tests/interrupt-user-mode-49c9f86`).
- The kernel compiles. No suite has run on these commits.
- The suites run on one of Tom's machines, not in this orb. After they pass: push 6f199a7 to linux#169 and 49c9f86 to distro#697 with --force-with-lease, once each, update both descriptions, subscribe to CI, and send the coordinator both heads and the results. Both stay drafts.
- #697's pin also brings in linux#151 (`O_DIRECT`); it is in the changelog and must be named in the description.
- Rules from Tom: never poll with sleep, end the turn instead. Start no long build, suite or measurement in this orb; hand over branch, commit and commands.
