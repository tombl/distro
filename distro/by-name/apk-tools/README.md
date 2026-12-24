# apk-tools v3

apk is the guest package and root-filesystem installation model. Nix remains
the source build language: guest derivations are ordinary root-shaped outputs,
and packaging happens at the repository boundary rather than inside the stdenv.

Every guest derivation becomes a native v3 APK at the repository or image
boundary. Name, version, description, and Nix license metadata are used by
default; overrides and runtime metadata live on the derivation's
`passthru.apk`. Guest software is statically linked, so dependencies are only
the declared runtime packages and shared data:

```nix
stdenv.mkDerivation {
  pname = "example";
  version = "1.0";
  passthru.apk = {
    depends = [ "busybox" ];
    replaces = [ "busybox" ];
  };
}
```

Images are built with `mkImage` (documented in
`distro/build-support/image/default.nix`), which installs a package selection
at build time: it resolves `depends` by name against the package scope, indexes
exactly that closure, runs the host apk implementation under fakeroot into a
root tree (including the native installed database), layers product `files` and
`links` on top, and encodes the tree as EROFS or ext4. The package, repository,
and system-install helpers in `distro/build-support/apk` are private to the
scope.

Host and guest apk-tools are both version 3.0.5. The target executable is
static and includes the CA bundle needed by bundled libfetch. Its wasm changes
disable mmap-backed file input and run package scripts/triggers through callback
`clone()` rather than `fork()`.

These repositories are unsigned, and the images are built with
`--allow-untrusted`. [Publishing packages](../../../contributing.md#publishing-packages)
describes the public repository, which recipes build.

`replaces` permits the selected full userland package to overwrite a BusyBox
applet (and lets util-linux win its shared `kill` path over coreutils). apk does
not keep a stack of the overwritten bytes: removing the winner removes that
path. Run `apk fix` on the still-installed provider you want underneath—for
example, `apk fix coreutils` after removing util-linux—to restore its files.
