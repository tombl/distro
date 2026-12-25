# Linux 7.4 (tombl/linux#111)

**Goal:** get #111 ready to merge next, then answer review questions until it is merged. It stays a draft until Lowland has read it.

## State, 25 December 2026, 16:40 UTC
- linux#111: branch `linux-7.3.11`, head `852c20b58dd4`, open, draft. Contains `wasm` up to `396bee589df8`; GitHub's build passed. **It now conflicts** with `wasm` at `e5b03b48b608`.
- distro#564 (host half of `kernel.get_wall_msec`): merged. linux#123: merged. linux#102: open, ready. linux#106 and distro#549: open drafts. No open PR is based on #111's branch.
- 7.4 tests on `852c20b58dd4`: 116 of 160 checks ran, all pass (`74.tsv` 106, `risky.tsv` the rest). The other 44 are run 6 on Tom's lava. The `wasm` run was never done.
- Boots without kernel warnings. Same 50 imports and exports as `wasm` at `396bee589df8`.

## Branches in tombl/distro
- `test/linux-7.4` `8b4c9a2c`: 7.4 with its headers and the moved `openat2` recipe.
- `test/linux-7.4-headers` `7375d138`: same kernel with `main`'s headers, for `site-live` and `clang-check-hello`.
- `test/linux-wasm` `e224747b`: `wasm` at `396bee589df8`.
- `backup/linux-7.4` (this one): `test/linux-7.4` plus `handover/` (scripts, results, all logs, #111's old and current description).
- `backup/linux-7.4-old-{74,headers,head,wasm}`: superseded test pins, kept only as a record.

## Decisions
- Lowland: merge `wasm` in, never rebase or squash; leave out linux#106; compare both kernels on one distro commit; host imports go in the pin bump's PR.
- Tom: no sleep polling, and no new long runs in an orb. Only he merges.
- Mine: `ramfs` holds a folio reference for its private data; the UAPI guards for missing memory syscalls are back; two checks used `main`'s headers, to avoid recompiling the guest's clang.

## Left, in order
1. Read run 6. For a failure, run that check on `test/linux-wasm` before blaming 7.4.
2. Merge `wasm` again. A trial merge gave one text conflict, `arch/wasm/include/asm/linkage.h`: probably keep `_THIS_IP_ 0UL` and leave out `cond_syscall`, as 7.4's side does. `ramfs_fileattr_set` and `ramfs_getattr` (linux#155) still take a non-const `struct mnt_idmap *` in `inode.c` and `internal.h`; 7.4's `fileattr_set` needs const. Review linux#127, #151, #153 and #154 against 7.4 too. None of this is built.
3. Pin the new head, recompute the headers hash, boot, rerun the checks, and compare with the new `wasm`.
4. Update #111's description: test numbers, the new merge, and distro#564, which has merged.
5. Send Lowland the second report: comparison, pin bump needs, PRs based on the branch (none).

## Pin bump needs
Headers `outputHash` `sha256-pUzCayNXLZ2ADlajvUSiHNJrzA9vwQgxt6T8rI27U6w=` (for `852c20b58dd4`), the `openat2` recipe from `test/linux-7.4`, and no host change for 7.4 itself. musl's build doesn't change; the sysroot, LLVM runtimes, guest packages and guest clang rebuild. That clang build is untested.

## Traps
- With an old headers hash Nix silently reuses the old headers; only `linux-check-headers` notices.
- `site-live` with new headers recompiles the guest's clang (2,854 steps).
- The `memfd`, `tmpfs-pages` and `proc-busy-args` tests exist only on the test branches; distro#698 landed without them.
- Nix deletes unrooted sources when the disk runs low. `both.sh` deletes earlier results. Scripts have this VM's paths, and `kbuild.sh` names a deleted compiler.

## Commands
    git merge origin/wasm                                      # in tombl/linux, on linux-7.3.11
    git archive --prefix=source/ <rev> | tar x -C <dir>; nix hash path <dir>/source
    handover/scripts/pin.sh <worktree> <full rev> <hash>
    nix build --no-link .#linux.headers                        # with a fake outputHash, prints the new one
    CHECKS="<names>" handover/scripts/run-checks.sh <worktree path> <tag>
    nix flake check -L --keep-going --max-jobs 1 github:tombl/distro/e224747b27d50074ff2e0d51d40fbd513234868a   # old wasm
