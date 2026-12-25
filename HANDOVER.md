# Handover: process and exec PRs

**Goal:** get the open process and exec PRs of tombl/linux and tombl/distro merged, or dropped by Tom. State on 25 December 2026, 16:45 UTC. Nothing is running. Merged: linux#91, #127, #158, #167. Closed and replaced: linux#87, #92, #97, #108, #109, #141.

## Open PRs, all drafts

| PR | Head | State |
| --- | --- | --- |
| linux#168, `virtio/reset-irq` | 9186c235ec90 | Tested, merges cleanly. Boot and power-off get faster with many disks. |
| distro#705, `virtio/reset-irq` | c21879fee1c7 | #168's host half and pin. Was green; now conflicts with main. |
| linux#88 | 9b3512e53352 | Old version. The newer one is `perf/copy-exec-reuse`, below. |
| linux#149 | bf0a2dfaf212 | Parked. It only cut failed Safari 26.4 page loads from 8.8% to 3.8%. |
| distro#477 | 329d136b9074 | Both halves are on main or `wasm`. Only a test is left (`tests/busy-cpu`). |
| distro#509, #537, #570 | f205ebfe8ae8, 200f88a1a5eb, 4a2fa7e5b0ad | Kernel fixes are merged. Only tests are left (`tests/kernel-fixes`). |
| linux#163 with distro#608 | f5f6c4f419d3, 4842164c1422 | Belong to another owner. Don't push. |

## Left to do, in order

1. Wait for the next pin PR on distro (it covers the kernel PRs merged since distro#564), then for Lowland's word. Then linux#168 merges, and distro#705 right after it.
2. After #168 merges, rebase distro#705 and pin the `wasm` commit that contains #168, in one push. Conflicts: the pin in `distro/by-name/linux/package.nix`, and `packages/lowland/src/virtio/device.test.ts`, where distro#708 added a second `imports.reset(0, done)` that also needs the irq argument. Check that this test still sees the reset finish.
3. When distro#691 is in, move `trap-signal`, `overlay-rename`, `ramfs-rename` and `clone3-unsupported` to Node tests. Then ask to close distro#509, #537 and #570.
4. Fix `tests/busy-cpu`: it fails now and then under load. Waiting until the program computes is my untested idea. Then ask to close distro#477.
5. Redo linux#88 on top of linux#143 and distro#581.

## Branches without a PR

- `perf/copy-exec-reuse`, linux b46634b96523 and distro 390c7c594a5b: 72 to 47 ms per shell command. The full suite never ran on it.
- `tests/kernel-fixes` af98322d1352 and `tests/busy-cpu` 4a59f164113d, both on distro.
- `hide-sigaltstack` on musl, 6457576f0d64. No packages were rebuilt with it. Lowland later said to leave `sigaltstack()` a stub, so ask before using it.
- `trial/91-163-interrupt-user-mode` on linux, 51a92aa21a75: a merge that never booted.
- `backup/webkit-hang` 8581570890c3: stacks, log and scripts of the 300-page run. `backup/remote-memory-test`: a dropped test fix; the old test passed 10 of 10 under load. On linux, `backup/process-exec-commits` holds the tested commits as parents of its tip, and `backup/disks-on-127` is obsolete.
- This branch: scripts, the unpushed probes (`fold.c`, `bss-o2.c`, `exec-creds.c` in `scripts/probes/`), raw logs and two uncommitted patches. `README.md` says what each is.

## Decisions

- **Tom:** drafts only, and only he merges. Don't close existing drafts without asking. No new Nix packages, Nix checks or shell tests. A host half goes in the same PR as the pin that needs it. distro#608's fix runs in all of Safari. Never poll with sleep.
- **Lowland:** only Lowland changes ready marks. Nothing lands between a kernel PR and its pin PR. linux#143 goes before the #88 redo. The message port deadlock in WebKit stays as it is until Safari ships WebKit's fix (`test/webkit-port-deadlock`).

## Traps

- The scripts use fixed paths: `/home/user/workspace/{repo,wt,kernels}`, and `scripts/` lived in `repo/.amp/in/orb-backup`. `kbuild.sh` names a Clang 22.1.8 store path, but main moved to Clang 23.1.8 (distro#588).
- The scripts overwrite `packages/lowland/vmlinux.wasm`, so check which kernel is in a checkout before a run.
- `guestAgent()` changed in distro#700. `disks.mjs`, `irqmem.mjs` and `hang2.mjs` need an older checkout.
- A kernel with linux#168 hangs at its first device without distro#705's host code.
- Today's WebKit can't show linux#163's effect. `webkit-old.sh` uses WebKit 26.4 and needs `playwright-core` 1.59.1 in `pw159/`, its browsers (`old-webkit.nix`) and Mesa 26.0.5.
- tombl/linux no longer has a CI workflow (linux#172).

## Commands

    # kernel, in a linux worktree at wt/kbuild
    nix develop .#linux -c scripts/kbuild.sh name=commit
    # Node suite and browsers on that kernel
    scripts/suite2.sh name <distro checkout>
    scripts/chromium.sh name <distro checkout>
    # all of distro#705's checks, one after another
    for c in lowland-check-tests-integration browser-tests-check-{chromium,firefox,webkit,service-worker,site-live}; do nix build .#checks.x86_64-linux.$c -L --no-link; done
    # a probe
    nix develop .#busybox -c sh -c 'cd scripts/probes; $CC -O2 -o bss-o2 bss-o2.c'
    scripts/in-test-env.sh node scripts/probe.mjs <distro checkout> <cpus> <program>
