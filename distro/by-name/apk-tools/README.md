# apk-tools v3

This copy installs the packages in the images that Nix builds: the runner's
root filesystem and the disks of the VM tests. The package that guests install
is a recipe, in `packages/lowland/src/pkgs/apk-tools`.

`mkImage` (documented in `distro/build-support/image/default.nix`) turns each
derivation it is given into a native v3 APK, with name, version, description
and license from the derivation and the rest from `passthru.apk`. It resolves
`depends` by name against the package scope, indexes exactly that closure, runs
the host apk implementation under fakeroot into a root tree (including the
native installed database), layers product `files` and `links` on top, and
encodes the tree as EROFS or ext4. The helpers in `distro/build-support/apk` are
private to the scope.

All guest checks use `vm-test.installedTest` or `vm-test.installedDisk`, thin
wrappers over `mkImage`. They boot APK-installed systems through one generic
boot initramfs (`vm-test.bootInitramfs`); there is no test-specific
raw-initramfs path.

Host and guest apk-tools are both version 3.0.5. The target executable is
static and includes the CA bundle needed by bundled libfetch. Its wasm changes
disable mmap-backed file input and run package scripts/triggers through callback
`clone()` rather than `fork()`.

Local system construction uses `--allow-untrusted`.
