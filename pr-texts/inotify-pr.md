Programs in the guest can now wait for files to change. File watchers call `inotify_init1()`, which failed with `ENOSYS`: uutils' `tail -f` stopped with an error, and GNU `tail -f` fell back to checking once a second.

The build rule turns on `INOTIFY_USER`, because which optional features to ship is a choice for this repository and not for the kernel's defconfig. The kernel pin doesn't move.

**Limit:** changes the host makes in a shared folder raise no events in the guest. FUSE does the same on every Linux. The changelog says so.

**Proof:** a new Node guest test has a watcher asleep on a directory while a file in it is created, written and deleted.

| Kernel | Result |
| --- | --- |
| main's, at 9cfe8f278cd4 | fails: `ENOSYS` |
| With this | passes: create, modify, close and delete arrive, in that order |
| With this, debug build | passes |

In an orb, all 143 guest tests pass with this kernel, and both the release and the debug build end with `CONFIG_INOTIFY_USER=y` in `.config`. The other checks, including the browser tests, are left to CI. With this change on main as it was before https://github.com/tombl/distro/pull/564, 119 of the 157 checks ran, and all passed.

**Size:** 9.4 KB more to download, or 0.6%.

| Kernel | Raw | Brotli |
| --- | --- | --- |
| main's | 5,620,793 | 1,525,775 |
| This | 5,653,850 | 1,535,198 |

**How the test watches:** the BusyBox in the test system has no `inotifyd`, so the guest agent, which runs any system call the host sends, makes the inotify calls. That needed two host functions exported from their modules, `syscall` and `connect_session`. They aren't in the package's public API, and nothing was added to the guest or to Nix.

**Risk:** the test covers a directory on the initramfs, not every filesystem.

Replaces https://github.com/tombl/linux/pull/128 and https://github.com/tombl/distro/pull/560.
