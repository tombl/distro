Moves the kernel from 7.1.5 to 7.4, by merging the releases: first 7.3.11, then 7.4. The port then needs five small commits, for a renamed interrupt API, exec flags, the debug defaults, the host linker, and a virtio function that now returns an error pointer instead of `NULL`.

**Reading order:** the five commits. In the merges, only the conflicts matter, and they are all in the first one: `git show --remerge-diff e2d595dd8e87 -- arch/wasm fs/erofs fs/fuse kernel mm`. 7.4 doesn't contain the 7.3.y fixes under the same commits, so a plain merge would conflict in 532 files. It was merged with 7.3.11 as the base instead, and then nothing conflicts.

**Merging**
- This goes last, after the other kernel PRs, and stays a draft until then.
- Use **Create a merge commit**. A squash loses the link to the release, and the next upgrade would conflict in hundreds of files.
- Once https://github.com/tombl/linux/pull/106 is in, `arch/wasm/kernel/syscall.c` conflicts in one place. Keep `regs->user_mode = 0` before the call that enters the syscall.
- Once https://github.com/tombl/linux/pull/103 is in, its three `ramfs` functions must take a `const struct mnt_idmap *`. That is commit `e3cac4c253eb`.
- `integration/linux-7.4` has both of these done.
- 7.4 includes the fix for reading compressed EROFS files to the end, so https://github.com/tombl/linux/pull/105 isn't needed as well.
- The branch is still called `linux-7.3.11`, because other PRs are based on it.

**Proof**
- The port's changes to 7.4 were compared line by line with its changes to 7.3.11. The only differences are the virtio fix, and one selftest Makefile change that 7.4 makes itself.
- This branch boots, and gives the same kernel test results as `wasm` does today: 70 pass on both, and the same 17 fail on both, because they need the other open kernel PRs. One more, the `kcmp` selftest, times out on `wasm` and sometimes here. The LTP tests were not compared.
- With the other open kernel PRs in it, the same merge passes all 209 kernel tests and 284 guest tests. That kernel is `integration/linux-7.4`, which https://github.com/tombl/distro/pull/549 pins, so this has to land before that. It also passed the browser tests in Chromium, Firefox and WebKit.

