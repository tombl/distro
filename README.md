# Kernel feature work: what existed only in one VM

Saved on 25 December 2026. Nothing here is meant to merge. The finished work is merged:
distro#564 with linux#132 (guest clock), distro#575 (/dev/shm) and distro#712 (inotify).

## Commits

Each is a parent of this commit, so `git show <commit>` works after fetching the branch.
The kernel's are on the branch of the same name in tombl/linux.

| Was | Commit | What |
| --- | --- | --- |
| distro-613, uncommitted work | 56e47666b4d71996ca1b5bba8a7abcbc39691be4 | snapshot of the worktree |
| distro-clock, uncommitted work | 1b3b70f412919e87dc9e8e5eb85b84946959dfcc | snapshot of the worktree |
| distro-interrupt, uncommitted work | f4a7d6e3dafa3b166b6e85137ba52618985d8584 | snapshot of the worktree |
| distro-split, uncommitted work | a0f8275c01dbe6e27db9111b20a3a73d5fa3ddfc | snapshot of the worktree |
| local/cpu-limit | 1be4e806c2dfa3a14326af8d7687586de40f8f39 | basic-init: test cpu.max |
| local/executor-config | dc96e24952732efa385a2603527e21f1e47cb532 | basic-init: test what a build sandbox needs |
| local/host-sleep | d7e26f55b1c9d93b520f753fc68238c0e77903a2 | local: clock |
| local/inotify | 374654fae0816470b410387490a1f290529bfda2 | basic-init: test inotify |
| local/ipv6 | d064d4694207655bacfc8c3f3824b5234e500191 | busybox: find IPv6 listeners in the network test |
| local/monitoring | 4156cbdb837a7a25e3cfbac96661e09fd24300c7 | basic-init: test the counters that monitoring tools read |
| local/packet | 782458c91cc818f3f919031c16a2098e18bc81f9 | basic-init: test packet sockets |
| half/clock-pinned | 3e4928c8912b2c0e92b7e8fe4eca107aa2910d19 | kernel: keep the host's time, also after the host slept |

The tests on the local/ branches are C tests in distro/by-name/basic-init. A tidier set
is on `handover/kernel-feature-tests`, where a feature's pin PR should start. The IPv6 pin
needs commit 4820960 from there: without it BusyBox's network test hangs.

## Files

- `scripts/`: how the kernels were built and tested. They hold absolute paths of the old VM,
  and store paths that need rebuilding. `each-check.sh` runs every check in its own Nix run,
  because one `nix flake check` keeps all the test disks and filled a 64 GB disk.
- `scripts/kernel-sizes.txt`: raw and Brotli sizes per feature.
- `results/`: a line per check, and every log in `logs.tar.xz`. A log is overwritten when its
  check ran again, so `each-*.log` mixes the inotify and clock runs; `clock.txt` is the
  complete run for distro#564, 157 of 157. `each.txt` is a partial inotify run on an older base.
- `pr-texts/`: PR descriptions, some of them older than what GitHub has.

In `results/feature-tests.txt` the packet socket test and host-sleep fail. Those are early
runs: that host lacked the clock's import, and `results/combined.txt` has the later packet run.

## Not tested

- The clock after a real laptop sleep, or a sleep in Safari. The tests move `Date.now()`.
- Inotify on filesystems other than the guest's initramfs.
