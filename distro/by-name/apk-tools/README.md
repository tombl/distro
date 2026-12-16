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

`repository` contains every by-name package that runs on the guest, unless its
metadata opts out: build-machine tools set `meta.badPlatforms` to exclude wasm,
and internal guest programs (test suites, smoke tests, libraries the stdenv
links) set `meta.hydraPlatforms = [ ]`. Images receive those as derivations. The
site publishes `site.repository`, which is `repository` plus its `lowland-boot`
payload, and a booted guest installs from it. Images are built with `mkImage`
(documented in `distro/build-support/image/default.nix`), which installs a
package selection the same way at build time: it resolves `depends` by name
against the package scope, indexes exactly that closure, runs the host apk
implementation under fakeroot into a root tree (including the native installed
database), layers product `files` and `links` on top, and encodes the tree as
EROFS or ext4. The package, repository, and system-install helpers in
`distro/build-support/apk` are private to the scope.

All guest checks use `vm-test.installedTest` or `vm-test.installedDisk`, thin
wrappers over `mkImage`. They boot APK-installed systems through one generic
boot initramfs (`vm-test.bootInitramfs`); there is no test-specific
raw-initramfs path.

Host and guest apk-tools are both version 3.0.5. The target executable is
static and includes the CA bundle needed by bundled libfetch. Its wasm changes
disable mmap-backed file input and run package scripts/triggers through callback
`clone()` rather than `fork()`.

Repositories built by Nix are unsigned and local system construction uses
`--allow-untrusted`. Release signing remains outside Nix so a private key never
becomes a derivation input or enters the store.

Package files are named `<name>-<version>.<identity>.apk`. The suffix is the
first 16 hex digits of the package's v3 identity hash. The index records this
pattern as its `pkgname-spec`, so apk can find each file from the same
`.../wasm32/Packages.adb` URL. A change to package metadata or any payload
file gives the package a new URL, even if its version stays the same. A change
to compression alone keeps the identity. In that case publication fails if
the bytes at the immutable URL differ.

Publishing is append-only. Each deployment uploads new packages, then replaces
the signed `Packages.adb` index. An older index still resolves to the same
files, even after a package leaves the current repository. Use `apk update`
to get the latest index. To roll back, publish the previous package set with
the current publisher. The old `rclone sync` workflow would delete packages
still referenced by installed machines.

Build the distro's repository, or the one the site publishes, with:

```console
nix build .#repository
nix build .#site.repository
```

The repository checks boot package-installed ext4 systems. One invokes target
apk to install jq, Lua, and a scripted package from a nested local repository;
another installs Bash, coreutils, file, ncurses, and util-linux by name and
verifies their dependency, ownership, replacement, and removal behavior.

`nix build .#checks.x86_64-linux.repository-check-publish` exercises the
publisher with a disposable signing key and a local bucket. It checks a fresh
signed install, retention of earlier packages and refusal to overwrite an APK.

`replaces` permits the selected full userland package to overwrite a BusyBox
applet (and lets util-linux win its shared `kill` path over coreutils). apk does
not keep a stack of the overwritten bytes: removing the winner removes that
path. Run `apk fix` on the still-installed provider you want underneath—for
example, `apk fix coreutils` after removing util-linux—to restore its files.
