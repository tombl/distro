# distro#588 and what follows (Lowland's decisions, 2026-12-25)
- #588 lands as it is at 131245c993ce. Order: llvm-project#6, musl#18 to #21, busybox#8, #588, #616, #621, #622, #691.
- Lowland is reading those six and #588: no pushes, description edits or draft/ready changes. Report problems at once.
  Only exception: when Tom merges musl#18, #19 or #20, change the next PR's base to master.
- When #588 merges: note the time and set a schedule for about 1.5 days later. If distro#581 isn't ready about 2 days
  after the merge, tell Lowland; the changes below then get a rebuild of their own.
- Go in with distro#581 and linux#143: llvm-project#7, #8, #9 (4853709d1bbf), #11 (guest test: clang-test-replace-running.patch),
  distro#658 (close it with a link once taken), and musl#32
  (rev c83af4f82966cd8d0d88bf64cdadb938659fbb38, hash sha256-HsuL2rdisKTYunVZHbZS5+4ENigMEaqFSIKlqnfEDK8=),
  which needs linux#159 (417f1bf4483d) in main's kernel pin.
  llvm-project#7 and #8 can't ship without linux#143 and #581, so a rebuild of their own leaves those two out.
- Owed to Lowland: how long #658's compiler build took in CI (build job started 2026-12-25 10:16:57 UTC).
- Ready PRs: never push to them or make them drafts without asking Lowland.
- Don't move #550, #551 or others until the guide for #691 arrives. Never rebase onto #549.
# Update: ONE musl merge. Base of musl#21 only -> master; Tom merges #21 with a merge commit. Leave bases of #19, #20 alone.
- After facts are in the descriptions: mark musl#21, llvm-project#6, busybox#8 ready (Lowland asked). Heads must not change.
- musl#30 and branch musl/no-shared-memory-followup also join distro#581's rebuild.
- The kernel pin past linux#159 is the T3 guest runtime agent's, not mine.
- After Tom merges musl#21: check master contains the commits of #18 (483d63b7), #19 (1b8ad51e), #20 (057842c7). If all are there, close #19 and #20
  with a comment linking #21. If #18 isn't marked merged by itself, tell Lowland. If any commit is missing, close nothing and tell Lowland.

## distro#581 rebuild: musl#30 (from the small bugs thread, 2026-12-25)
- #581 pins musl `posix-spawn-stop`, not `master`. musl#30 merges into it cleanly; the pin needs a commit that has both.
- #581 also needs distro#618 (on main, not in that branch yet) and both commits of tombl/distro `musl/no-shared-memory-followup` (67b679d). One adds `--with-rand-seed=getrandom` to OpenSSL's configure flags; without it OpenSSL doesn't compile with musl#30.
- They built every C package and ran guest checks. NOT covered: Rust and the guest's Clang. We must cover those.
## Plan changes (Lowland, 2026-12-25)
- After distro#588 the order is just distro#691 (whole new build system; replaces #549, #616, #621, #622). Recipe PRs wait until told #691 is ready.
- No new Nix packages, Nix checks or shell tests. Compiler/kernel bootstrap changes in Nix carry on. Test parts of #315 and #658 become Node tests after #691.
- Kernel pin PR: distro#698 (T3), wasm 6ef2b9e4596d, includes linux#159.
## Update 12:30 UTC, 2026-12-25 (Lowland)
- One push to #588, only after Lowland's yes on musl: new musl pin (`master` with both #21 and the `__simple_malloc` PR), take out the checks
  cancel-blocked, realloc-large and spawn-stop (keep them on a pushed branch; they become Node tests on #691), add the changed malloc-failure test
  (basic-init/malloc-failure-at-limit 8bebcb6) and the brk/user-memory-rlimit test changes (basic-init/malloc-without-free).
- Then run the three from that branch on #588's final commit and put the result in #588's description.
- __simple_malloc: musl branch simple-malloc-out-of-memory (worktree musl-lite), tests in worktree distro-lite, scratch tree distro-lite-fix,
  runner lite-all.sh (service liteall, log /tmp/lite.log). Lowland reads the diff first, then the PR is opened.
- WARNING: `amp orb service` restarts a command that exits. End benchmark scripts with `sleep infinity` and never run two at once.
- 13:25 UTC: musl#21 pushed (eceff12d8256), waiting for Tom. #588 waits until #21 and the __simple_malloc PR are both merged.
- __simple_malloc tests (basic-init/malloc-without-free) stay on a branch, NOT in #588; a Node test runs them after #691. The musl PR says how they were run.
  Lowland must say yes to the diff before the PR is opened. Scratch variants: orb-backup/lite/, lite2.sh.
- musl#33 = the __simple_malloc PR (7bd15e9d0b57), open and ready. NO more pushes. musl has no CI at all.
- musl#21: no pushes and no title change until Lowland decides on the two repeated timing rows.
- musl#21 MERGED as db4da3ee4835 (all four commits in master); #18, #19, #20 closed, branches kept. Next: wait for musl#33, then the single #588 push.
- 14:10 UTC: musl#33 merged; musl master ecd1eb4a68c8. #588 rebased locally: branch clang-23-rebase (worktree distro-588, on main 9c96aed), NOT pushed yet.
  Lowland approved the one push after testing in the orb. Three checks: branch basic-init/musl-fix-checks (worktree distro-588-tests), push it too.
  Scratch: distro-588-scratch (adds #33's brk/user-memory-rlimit), service first588 (cwd distro-588-scratch!), log /tmp/588-first.log.
  Leave the kernel pin alone (distro#564 moves it). When CI is green: mark #588 ready; report head, test differences from main, size and speed rows against main.
  If anything fails because of musl: stop and tell the coordination thread. Services are per folder: stop from the folder they were started in.
- 15:15 UTC Lowland: don't grow #588; clang-check-hello and browser-tests-check-site-live may first run in CI. llvm-project#9 + distro#658 go with llvm-project#7/#8 in the NEXT toolchain update,
  just before the tmap chain (#581). Start none of that now. Full check run: service all588 (cwd distro-588), /tmp/588-all.log; `formatting` fails here only because oxlint can't get its memory.
- 15:34 UTC: #588 PUSHED at 3047b24bede3 on Lowland's request, draft, CI run 51807889829 (seeds Cachix). DON'T push again without asking; a push would cancel the run.
  One more push is planned after distro#564 merges. Mark ready only when CI is green on the final head. Local: 135/136 passed, only formatting (oxlint memory).
  basic-init/musl-fix-checks pushed (three checks on top of 3047b24). TODO while CI runs: #588 description (588-body.md, @@PROOF@@), size and speed rows against main.
- 15:54 UTC: #588 PUSHED at f5978d412095 on main 9cfe8f278cd4 (distro#564, #708 in), draft, CI run 51810327791. basic-init/musl-fix-checks f1cb142e on top of it.
  When CI is green: mark ready (Lowland said so), send head, test differences from main, size (/tmp/sizes.log) and speed rows (speed.sh, /tmp/speed.log).
  Still to do: run cancel-blocked/realloc-large/spawn-stop on f1cb142e; #588 description (588-body.md).
- NEW RULE (Tom, 16:00 UTC): never poll with sleep; end the turn and let subscriptions wake me. No new long builds/suites/measurements in this orb: hand branch+commit+commands to the coordination thread.
  Handed over: the three checks on f1cb142. Speed rows are in speed-rows.md (enough, no more rounds). At green: update description, mark #588 ready, report.
- 16:30 UTC: #588 CI green, description updated, marked READY at f5978d4. No pushes now without asking.
- #588 MERGED (see gh). Next: reminder about #581 due ~1.5 days after.
- #588 merged as 2d78b2e2e68d (16:31 UTC, tree same as tested for its own files). main CI run 51814950558, subscribed. Reminder set for 2026-12-27 04:30 UTC about #581.
- #589 rebased locally: branch rust-1.100-rebase 5751bd2 (worktree distro-589), clean, NOT pushed: asked Lowland whether before or after #691.
