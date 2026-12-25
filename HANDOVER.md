# Handover: `apk upgrade` crash fix, and machine as plain values (runtime PR 2)

**Goal.** (1) `apk upgrade` on an installed low.land must not crash the running machine. (2) Finish runtime PR 2, where devices replace plugins as in #549. Networking PR 6 waits for (2).

| Work | Branch and head | State |
| --- | --- | --- |
| Crash fix | `site/upgrade-while-running` 1ce0c053b180 | No PR. Merges cleanly with main 2d78b2e2. Waits for run 2 on lava |
| Its test scripts | `tests/upgrade-while-running` 67ebadce75b7 | Throwaway |
| PR 2, second half | `runtime/machine-values-2` 1780dde48aba | No PR. Run 7 is on lava. **Conflicts with main 2d78b2e2** |
| PR 2, first half | #708 | Merged as 7cf1a10d |

`runtime/machine-values` 88f993fdeb0f is superseded; Puck said to leave it alone.

## Crash fix
The upgrade deletes the modules that every new program loads, and the 404 kills the machine. The service worker now keeps a copy. The PR text is `handover/pr-upgrade.md`. Lowland's questions, in short:
- **When is the copy made?** When a module is first read from disk, at boot.
- **When are old copies deleted?** When another build starts its first worker. It has the disk open by then, so no older build runs.
- **Two tabs on two builds?** The second can't open the disk, so it starts no machine and deletes nothing.
- **Firefox?** Unchanged: it runs live. Read from the code, not run.
- **Program start**, median ms (range): Chromium main 87.3 (81.4–93.9), fix 87.0 (82.4–99.6); WebKit main 87.8 (83.3–96.2), fix 86.5 (81.7–93.0). Measured on 1f44bdd3, before the takeover was removed.

**Why the takeover was removed:** 1f44bdd3 called `skipWaiting()` in every browser. In its one WebKit upgrade run the machine died 2.6 s after opening, before any upgrade ("Service Worker context closed", `results/upgrade-wk1.txt`). The takeover is the likely cause, not a proved one. Without it, installed systems are protected from the second opening after the deploy, and a reload doesn't count. **Lowland accepted this, and the PR must say so** (the text does).

On 1ce0c053 only the Playwright install test has passed, in Chromium. The edited `upgrade-test.mjs` had never run before run 2.

## Decisions
- Tom: #549's API is the target; keep `{ signal }` on `connect()` and `init()`; only he merges.
- Lowland: two PRs; fix the crash in the service worker, with a stored copy. Left out of #549: `execCache`, `workerPool`, three-argument `virtio.reset`, DHCP option, offload, fs session resets, vsock `signal`. `network.attach()` stays until networking PR 6.
- `blockDevice()` and `FSError` stay as on main until runtime PR 4, and the PR must say so.

## Left, in order
1. When run 2 passes, open the crash-fix PR, not as a draft, with its results added. When CI is green, send Puck the head and start times. If WebKit fails again, find the cause first.
2. Move machine-values onto main. Git flags only the imports in `guest/filesystem.test.ts`, but that file, `guest/sparse-files.test.ts` and `network/network.test.ts` also use the old API. The typecheck finds them.
3. Rerun the checks: run 7 covers 1780dde4 only. Here it passed the typecheck and 33 focused Node tests.
4. Write its PR text (none exists) and open it when green.

## Traps
- `machine.exited` never rejects, so every caller must check `reason` for a crash.
- #697 turns `boot.ts`'s worker set into a map; whichever lands second keeps the map. #705 adds an argument to `virtio.reset`; update the calls in `virtio/device.test.ts`.
- `results/spec-main.txt` passes on unfixed code because the server still had the old build. `spec-main2.txt` is the real failure.
- `handover/scripts` expect to be in `.amp/in/orb-backup/`; `upgrade-check/` on the tests branch runs anywhere. `notes.md` is a log, partly out of date.
- Never commit `packages/lowland/agent.img`, a build product.

## Commands
```sh
# run 2: on 67ebadce, after pnpm install --frozen-lockfile
sh upgrade-check/upgrade-check.sh 1ce0c053b1803a85bcdf73b57cdfd55f2130c2eb webkit 3
sh upgrade-check/upgrade-check.sh 1ce0c053b1803a85bcdf73b57cdfd55f2130c2eb chromium 1
# then on 1ce0c053
nix build .#checks.x86_64-linux.browser-tests-check-site-live -L
nix build .#checks.x86_64-linux.browser-tests-check-service-worker -L
# run 7: on 1780dde4, and again after step 2
nix flake check -L --keep-going --option max-jobs 1
```
