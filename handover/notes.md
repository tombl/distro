- Whole change (drivers + plain values) is on origin runtime/machine-values, based on ea113ba.
- Node: all 134 lowland tests passed on it (node-full.log). Browsers, runner, VM tests not run yet.
- Split decided: PR A drivers on guest memory from main; PR B (runtime/machine-values) plain values, stacked.
- oxlint needs `sudo sysctl -w vm.overcommit_memory=1` on the small orb.
- net-bench.ts/.sh: base worktree needs vmlinux.wasm, agent.cpio, node wat.js.
- 12:50: now really on the medium orb (4 CPU, 8 GB). Don't swap again.
- Drivers PR branch: runtime/virtio-drivers, pushed at 95fe5f5, based on main 2bcfdee. Its 20 virtio/device/plugin tests passed on the small orb.
- Next: full Node suite, net bench (main vs branch, same machine, name the size), 3 browsers one at a time, runner, VM checks, then open the PR (not a draft) and tell Puck link, head, size, numbers.
- Full Node suite on 95fe5f5, medium orb: 138 passed (node-drivers.log).

## Bench, medium orb, 10 rounds, 24 MiB, median MB/s main -> branch (ranges)
g->h 3.2 (2.5-3.4) -> 3.4 (2.8-3.9); h->g 3.45 (2.9-3.8) -> 3.5 (3.3-3.6); g->g 10.95 (9-11.9) -> 11.75 (10.3-12.6); vsock 48.95 (39-63.2) -> 56.85 (46.2-61.1)
Drivers branch rebased on cb961f5 as fa3101d (not pushed yet). Suites: run-suites.sh, logs in /tmp/suite-*.log, results in suites.txt

## From Tom via Puck (later, start nothing now)
After tmap and dlopen land, he wants the wasm-to-host interface audited: as little logic as possible in the machine package, so a tiny wasmtime host in Rust could boot a machine. Until then: if a change touches kernel and host, prefer logic in the kernel, and name each import added or removed in the PR. Scope of the two PRs is unchanged.
All 8 suites passed on fa3101d (3 browsers, site-live, bridge x2, runner, lowland integration).
Main moved to a4bf1c9 (#706 changes TCP sending) -> old bench numbers stale. Now testing a DETACHED throwaway merge eef3527 (main a4bf1c9 + pushed 95fe5f5); merges cleanly, so no force-push needed. Local branch runtime/virtio-drivers is the rebased fa3101d; pushed head is 95fe5f5. Rerun bench -> bench-706.txt with /tmp/base at a4bf1c9.

Bench on a4bf1c9, medium orb, 10 rounds, 24 MiB
guest_to_host main 8.90 (6.9-10.2); new 9.15 (8.4-10)
host_to_guest main 11.70 (9.5-15.3); new 13.00 (11.7-15.3)
guest_to_guest main 11.85 (9.5-14.2); new 13.35 (10.8-14.4)
vsock_stdout main 57.25 (42.4-61.1); new 62.85 (48.8-73)
Running suites on eef3527 (run-suites.sh). Then VM checks from vm-checks.txt; left out: rust ones (rustc not cached), vm-test-outcomes + treefmt (need an uncached nodejs build; nix fmt passed instead).
eef3527: all 9 suites pass. Mutation (abort.ts never resolves) fails both stalled tests: good. PR body draft: pr-drivers.md. Next: VM checks -> /tmp/vm.log, then open PR from pushed 95fe5f5.
VM checks run in batches by run-vm.sh -> vm-results.txt (all at once fills the disk). #705 (draft, virtio.reset gets irq arg) conflicts only in virtio/device.test.ts; second to land adds the 3rd reset arg in tests. Tell Puck in the report.
OPENED #708 (head 95fe5f5, not draft) after 143 VM checks passed on the merge. Puck told. Next: CI, Lowland's review, then after merge move runtime/machine-values onto main.
CI on 95fe5f5 green (run 51796332206), site-live ran and passed. Told Puck; don't push to #708. Main now 9c96aed (#707).
Upgrade test for Lowland (main 9c96aed install -> merge 7a3430f): upgrade-test.mjs, worktrees /tmp/up-main /tmp/up-merge, assets /tmp/up-assets-*. No pushes.
FOUND: with main's build running from disk, `apk upgrade` of lowland-boot (after `apk update`) hangs >180s at "[syncing disks...]". Running control a4bf1c9 -> 9c96aed (no #708) with same script. Don't change the PR; tell Puck.
Lowland read #708 (95fe5f5): good as is, DON'T PUSH to it. Nit for runtime/machine-values: serveDevice()'s comment mentions kernel arguments and archives a device doesn't have yet, and has one overlong line; fix both there.
Lowland waits for the older-disk test. Send Puck the cause of the apk upgrade hang straight away once known (real hang or script?).
CONTROL (a4bf1c9 -> 9c96aed, no #708): apk upgrade ok, then plain `sync` hung 60 s. So not #708's. After reload the new build boots, files intact. Diagnosing with upgrade-diag.mjs (pending OPFS calls, /proc state). upgrade-test's root.ext4 export fails ("Download is starting"): use page /_headers -> need html page; fix.
merge1 (main 9c96aed -> merge 7a3430f): steps 1-4 all pass (keep.bin, new.bin, append survive), but apk upgrade hung on main's build at "syncing disks"; after reload apk db still lists the OLD version though /boot is new => ext4 writes not committed. Suspect block/journal side. Running diag-run.sh.
NOT a hang: the MACHINE DIES during/after apk upgrade (console stream closed; page swallows the error). Hypothesis: new process => new worker script from /boot/static/<old hash>/, which apk upgrade just deleted; SW falls back to server, 404. Proof runs: upgrade-diag4 (log 404s) and "mergekeep" assets (merge site + old static dir on the server).
CAUSE PROVEN: 404 on old worker.js after apk deletes /boot/static/<old>; with old files still served (keep1) everything passes incl. fsck. #708 not involved.
FINAL upgrade test PASS without old files too (upgrade-final.txt): crash, reload, new build boots, files intact, apk upgrade again repairs db, fsck clean. Worktrees removed. Waiting: Lowland offers #708 to Tom; who fixes the upgrade crash on main?

## NEW TASK (from Lowland via Puck), before runtime/machine-values
Fix the apk upgrade crash on main as its own small PR from today's main. Confirm which files are missing and who fetches them; compare 2-3 fixes, smallest first; send Puck the plan before writing a LARGE one. Needs a Node test: upgrade an installed disk, then run another command. No Nix, no shell tests. Must not lose unsaved writes. No logic in packages/lowland/src/machine that can live elsewhere.
#708 released, Lowland offers it to Tom. Keep head 95fe5f5. If it stops merging cleanly (e.g. after #564) tell Puck BEFORE pushing.
#708 MERGED. Upgrade fix: branch site/upgrade-while-running, commit a59a88a7 + uncommitted keptModules.clear() edit (amend). Plan sent to Puck. spawn-bench.txt running (a-main/b-fix/c-nobuffer). Then: rebase on main, WebKit run of upgrade-test (BROWSER=webkit), site-live + service-worker suites, open PR (not draft), subscribe, report. AFTER that: runtime/machine-values onto main.
Lowland's reqs for the upgrade-fix PR: copy in Cache API (done); test stops SW between upgrade and next command (Chromium); PR answers: when copied, when deleted, two tabs on two builds, Firefox; program start time before/after in Chromium AND WebKit. Open PR when done; when CI green send head+numbers to Puck. Prune rule changed: delete other builds' caches only when a build's machine/worker.js is kept.
bb74f50d on 7cf1a10d: spec passes; memory-only mutation fails after stopAllWorkers. Now spawn-bench2.sh (chromium, webkit) -> spawn-{chromium,webkit}.txt
service worker now serves modules from memory when unchanged (uncommitted amend). Chromium 8 rounds: main 87.3 (81.4-93.9), fix 87.0 (82.4-99.6) ms. Next: spawn-bench2.sh webkit 8; upgrade-test BROWSER=webkit; rerun spec; suites; amend; PR body pr-upgrade.md.
RULE FROM TOM (all threads): never poll with sleep; end the turn when waiting (subscriptions/messages wake us); one blocking command per own job; no excess repetitions; start NO new long build/suite/measurement in this orb: hand branch+commit+commands to Puck instead. Status lines go in own thread, not to Puck.
Upgrade fix final commit 1f44bdd3 (not pushed). WebKit times: main 87.8 (83.3-96.2), fix 86.5 (81.7-93.0). wk1 = WebKit upgrade run.
Dropped skipWaiting outside Firefox (WebKit takeover failure). Handing upgrade-check.sh runs to Puck.
Pushed 1ce0c053 (final). spec-run passes on it. Old up-* worktrees removed; upgrade-check.sh makes its own.
tests/upgrade-while-running pushed at 67ebadce (scripts in upgrade-check/), Puck told. Waiting for results before opening the crash-fix PR.
machine-values replayed on main 9cfe8f27 as local branch work/machine-values; dhcp.test.ts (from #707) still needs porting.
work/machine-values amended: 33 focused Node tests + typecheck pass. NOT pushed: origin/runtime/machine-values is at 88f993f, needs a force-push -> asked Puck. Then hand over: nix flake check -L --keep-going on it. PR draft still to write.
Pushed 1780dde as origin/runtime/machine-values-2 (no force-push; runtime/machine-values stays 88f993f). No PR. Waiting for Lowland: nix flake check on it, and the upgrade runs for the crash fix.
