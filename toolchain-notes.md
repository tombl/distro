# Open toolchain work, 2026-12-25 16:40 UTC

Below this note is tombl/distro#589 (Rust 1.100.1) as one commit, 5751bd243939, rebased onto `main` 2d78b2e2e68d. It applied without conflicts. **It hasn't been built or tested there**; the PR itself is still at cbf8f90c1d8e. Lowland hasn't decided whether it goes before or after #691. I suggested after, because #691 replaces the Nix recipes it changes.

Merged today: tombl/llvm-project#6, tombl/busybox#8, tombl/musl#21 and #33, tombl/distro#588. `main`'s CI is green with #588.

## Next toolchain update, just before the tmap chain (tombl/distro#581)

| PR | Head | What to know |
| --- | --- | --- |
| tombl/distro#581 | bd1bcbf67460 | Based on `wip/exec-path-base`. Lands with tombl/linux#143. |
| tombl/linux#143 | c09e740ccff2 | Kernel half of #581. |
| tombl/llvm-project#7 | 9eee3305c8b2 | Can't ship without linux#143 and #581. |
| tombl/llvm-project#8 | d9d9337ebc02 | On top of #7, same condition. |
| tombl/llvm-project#9 | 4853709d1bbf | Goes with tombl/distro#658. |
| tombl/distro#658 | fe5becf6b00b | Close with a link once its change is taken in. |
| tombl/llvm-project#11 | 7973e70668ad | Guest test: `scripts/clang-test-replace-running.patch` on `backup/toolchain-and-musl-scratch`. |
| tombl/musl#30 | 9e2cd1c8ab6b | Needs both commits of distro `musl/no-shared-memory-followup` 67b679d63f77. Without its `--with-rand-seed=getrandom`, OpenSSL doesn't compile. Rust and the guest's Clang are untested with it. |
| tombl/musl#32 | c83af4f82966 | Conflicts since #21 merged; move to `master`. The kernel part is on `main`. |

llvm-project#7, #8, #9 and #11 merged together cleanly and passed lld's tests (241 of 241). If #581 isn't close about two days after #588 (merged 16:31 UTC), Lowland decides whether the others get their own rebuild, without llvm-project#7 and #8. On CI, a full compiler build took 2 h 26 min and a linker-only one 1 h 20 min.

## Other open PRs

| PR | Head | Next step |
| --- | --- | --- |
| tombl/llvm-project#4, tombl/distro#414 | cf110e65813e, 99d50598f361 | Close when #581 lands. |
| tombl/musl#23, tombl/distro#567 | 741a88e97704, 146b5bea6f0c | Callbacks with the type they have. Move both to trunk; musl#23 conflicts since #21. |
| tombl/linux#111 | 852c20b58dd4 | Linux 7.4, after the other kernel PRs, as a merge commit. Its distro half doesn't exist yet; old material is in `toolchain/7-linux-7.3`. |
| tombl/linux#88 | 9b3512e53352 | After linux#143 and #581. |
| tombl/distro#315 | e0f485ed3fb5 | Only its test is still needed, as a Node test after #691. |
| tombl/distro#550, #551 | b503643147c5, 6ae2696645d9 | Move from `nix-free/cutover` to `main` after #691. |

musl#24 and #27 (not ours) also conflict since #21, because they are based on `posix-spawn-stop`. Don't delete that branch before they move.

## Tests waiting to become Node tests after #691

- `basic-init/musl-fix-checks` f1cb142af1ec: `cancel-blocked`, `realloc-large`, `spawn-stop`. They passed on #588's final commit.
- `basic-init/malloc-without-free` 09166b899f1d: `brk.c` and `user-memory-rlimit.c` for musl#33.
