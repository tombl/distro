Moves the kernel from 7.1.5 to 7.4, by merging the releases: first 7.3.11, then 7.4. The port then needs eight small commits. Five follow renamed or changed kernel interfaces, and three fix problems that testing on 7.4 found.

**Reading order:** the eight commits. In the merges, only the conflicts matter:
- The release merges conflict only in the first one: `git show --remerge-diff e2d595dd8e87 -- arch/wasm fs/erofs fs/fuse kernel mm`. 7.4 doesn't contain the 7.3.y fixes under the same commits, so a plain merge would conflict in 532 files. It was merged with 7.3.11 as the base instead, and then nothing conflicts.
- `wasm` was merged in twice on 25 December. In `f34664c0bb44`, the three `ramfs` functions from https://github.com/tombl/linux/pull/103 now take a `const struct mnt_idmap *`. `852c20b58dd4` has one conflict, in `arch/wasm/kernel/syscall.c`: the memory accounting from https://github.com/tombl/linux/pull/161 goes before 7.4's check of whether to run the syscall.

**Fixes that testing found**
- `73397b7a982c`: 7.4 warned at boot, because `kfree_const()` didn't recognise the port's static strings.
- `7f218e4dac3c`: sealing a memfd against writes failed with `EBUSY`, and tmpfs kept counting pages that had been dropped. `ramfs` now holds a reference for the data it attaches to a page.
- `d1a291100c9e`: the exported headers listed memory syscalls that we don't have, so the Rust packages didn't build.

**Merging**
- This goes next, not last. The other open kernel PRs follow on `wasm`.
- Use **Create a merge commit**. A squash loses the link to the release, and the next upgrade would conflict in hundreds of files.
- https://github.com/tombl/linux/pull/106 isn't in here. Once both are in, `arch/wasm/kernel/syscall.c` conflicts in one place: keep `regs->user_mode = 0` before the call that enters the syscall.
- No open PR is based on this branch.

**What the pin bump in distro needs**
- A new `outputHash` for the kernel headers: `sha256-pUzCayNXLZ2ADlajvUSiHNJrzA9vwQgxt6T8rI27U6w=`. It rebuilds the sysroot, the LLVM runtimes and the guest packages, including the guest's clang. musl's own source and build don't change.
- The `openat2` kselftest moved to `filesystems/openat2`, so its recipe has to follow.
- No host change for 7.4 itself: its imports and exports are the same as those of `wasm`. Both need the host half of https://github.com/tombl/linux/pull/132, `kernel.get_wall_msec`, which is in https://github.com/tombl/distro/pull/564.

**Proof**
- `852c20b58dd4` builds and boots without kernel warnings, on distro `main` at `9c96aed` with that host half.
- 116 of distro's 160 checks have run on it and all pass, including Chromium, Firefox and WebKit, the kselftests, and the Rust packages. The other 44, including the integration tests and LTP, haven't run on this commit yet. An earlier commit of this branch, `7f218e4dac3c`, passed the integration tests and LTP.
- The same run on `wasm` hasn't been done yet.
