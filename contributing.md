# Contributing

## Prerequisites

- Flake-enabled [Nix](https://nixos.org/download) on any Linux distribution.
  Nix bootstraps every other dependency, including the toolchains.
- On macOS, every package is a Linux derivation. Run nixpkgs'
  [Linux builder](https://nixos.org/manual/nixpkgs/unstable/#sec-darwin-builder)
  and select a Linux system explicitly, e.g.
  `nix build --system aarch64-linux .#busybox`.
- Clone this repository and enter `nix develop` (or
  `echo 'use flake' > .envrc && direnv allow`, if you use direnv) to get the
  pinned environment.

## Repository layout

- `distro/default.nix` defines the package set exported as
  `legacyPackages.${system}`. Use its `callPackage` to add a package and
  `overrideScope` to replace a dependency throughout the set.
- `distro/packages/<name>/package.nix` defines a guest package such as
  `busybox`. The directory name becomes its package name. Keep patches
  and build instructions with the package.
- `distro/toolchains/` supplies `toolchains`, including the compiler,
  Linux and musl. The guest `stdenv` and language builders use those tools.
- `packages/` and `apps/` hold workspace projects and their build recipes.
  For example, `js.kernel` lives in `packages/kernel` and `site` in `apps/site`.
- `distro/tests/` holds cross-package checks. In-tree recipes can request
  helpers like `vm-test` directly. Downstream code can inspect them under
  `tests` without adding them to every package's arguments.
- `flake.nix` projects the package set into build shortcuts, checks and shells.

## Package outputs

Target derivations are FHS-shaped filesystem fragments rooted at `$out`, not
bare collections of build artifacts. Static linkage makes libraries in
`buildInputs` build-time dependencies, but packages may still need a
dependency's data or programs at runtime. In that case, overlay the dependency
into the package's own output during installation. When the need is another
whole package, declare it by scope attribute name in `passthru.apk.depends`
instead; `mkImage` installs that dependency closure. An image should be able to
include a package without separately knowing its transitive runtime needs.

Runtime overlays must not contain conflicting paths. If two fragments need to
provide the same path, resolve that ownership in the packages rather than
depending on image composition order.

## Building and running

- **Stage new files before running any Nix command.** Flakes copy a Git worktree
  through the dirty-tree fetcher, which includes tracked edits but silently
  omits untracked files. Run `git add <new-file>` before `nix build`,
  `nix develop`, `nix fmt`, or `nix flake check`; otherwise a build can pass
  without seeing the file you just added.
- `nix run` builds and starts the system in your terminal. Run
  `nix run . -- --help` for debug flags and host integration options.
- `nix run .#serve` hosts the same site published at https://linux.tombl.dev so
  you can poke it locally with browser devtools.
- `nix build .#<pkg>` builds one package; `nix flake check` builds every VM and
  formatting check.
- `nix develop .#sdk` is a shell for porting outside Nix: `$CC`, `$CXX`,
  `./configure`, CMake, and `meson setup --cross-file wasm32-unknown-linux-musl`
  all target the guest with no extra flags.

## Formatting

Run the repository formatter before sending changes:

```
nix fmt
```

This runs the same formatter set as the flake's formatting check.

## Working on dependencies

Each source is pinned by the package that owns it. Override the package's `src`
argument to point it at a local checkout:

```
nix build --impure --expr '
  let
    distro = builtins.getFlake (toString ./.);
    wasmpkgs = distro.legacyPackages.${builtins.currentSystem};
  in
  wasmpkgs.toolchains.musl.override { src = /home/me/src/musl; }
'
```

For toolchain-sized dependencies where a clean rebuild is too slow, work inside
the package's own environment instead: `nix develop .#toolchains.llvm-toolchain-unwrapped`
gives a shell with the exact compilers and flags, and cmake/ninja keep their
incremental state in your checkout.

## Debugging tips

- Enable DWARF debugging information for a single package with
  `wasmpkgs.busybox.override { stdenv = wasmpkgs.stdenvDebug; }`, or for the
  whole scope by importing `./distro` with `debug = true`.
- Use Chrome DevTools with the
  [DWARF debug extension](https://goo.gle/wasm-debugging-extension)
