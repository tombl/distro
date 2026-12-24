# Contributing

## Prerequisites

- Flake-enabled [Nix](https://nixos.org/download) on any Linux distribution.
  Nix bootstraps every other dependency, including the toolchains.
- On macOS, we recommend setting up the nixpkgs
  [Linux builder](https://nixos.org/manual/nixpkgs/unstable/#sec-darwin-builder).
  Select the builder's system with each build, for example
  `nix build --system aarch64-linux .#busybox`. Native builds on Apple
  silicon are best effort.
- Clone this repository and enter `nix develop` (or
  `echo 'use flake' > .envrc && direnv allow`, if you use direnv) to get the
  pinned environment.

## Repository layout

- `bootstrap/`: what Nix builds. `default.nix` is a wasm32 package scope with
  LLVM, Clang, musl, the kernel, the guest agent, BusyBox, `rustc` and `cargo`.
  `seed.nix` and `rust-seed.nix` make the two seeds of them, which recipes
  build everything else from. It needs nothing from `distro/`.
- `bootstrap/stdenv/`: how Nix compiles guest code. `default.nix` is the wasm
  stdenv, nixpkgs' generic stdenv with our fork toolchain behind its
  cc-wrapper. `platform.nix` names the target and `config.site` has its
  autoconf answers. Clang itself supplies the target's flags. The toolchain
  assembly and sysroot sit beside them.
- `bootstrap/by-name/<name>/package.nix`: package definitions, written like
  nixpkgs packages against the scope's wasm `stdenv`. Each directory becomes
  the attribute `<name>` with no registration, and holds everything only that
  package uses: patches, test scripts, configuration. Nothing in it refers to
  a path outside it, and it takes every dependency as an argument; the
  `by-name` check enforces both.
- `distro/`: the rest of the scope, layered on `bootstrap/`: the SDK, what the
  porting template uses (`mkApk`, `mkImage`, `vm-test`) and a few packages for
  both. Every other package is a recipe.
- `packages/*`: the JavaScript packages, built and tested with pnpm, and the
  scope's `jsPackages`. Each package's Nix recipe is its `package.nix`, and
  the native artifacts it owns sit beside it: `packages/lowland/agent/` is
  the guest agent (`guest-agent`) and
  `packages/lowland/test/guest/fixtures/` holds the guest programs its tests
  run.
- `apps/*`: deployables, built with pnpm. `apps/site` is low.land, including
  its root filesystem, the desktop's packages and the deployment
  configuration. `apps/bridge-site` is the `*.localhost.low.land` bridge.
- `flake.nix`: pins nixpkgs and instantiates the scope. Its `packages` output
  flattens the scope and `jsPackages` into one namespace, so
  `nix build .#linux` builds the kernel.

## Adding a JavaScript recipe

The npm package exposes the [recipe collection](packages/lowland/src/pkgs)
as `lowland/pkgs`. Put `recipe.ts`, the source pin, patches and guest tests
together in a directory named after the package. Export the recipe from
[index.ts](packages/lowland/src/pkgs/index.ts). See
[Package recipes](docs/recipes/packages.md) for examples.

Tests can boot a machine with just the packages they need: see `boot` in
[guest.ts](packages/lowland/test/pkgs/guest.ts).

Run `pnpm artifacts` once, and then `node --test src/pkgs/zlib/tests/zlib.test.ts`
in `packages/lowland` for a single package, or `pnpm --filter=lowland test:pkgs`
for all of them. To build without a network, set `LOWLAND_BUILD_INPUTS` to the
paths of the seed and the source archives, separated like `PATH`.

## Publishing packages

The APK repository at `http://assets.low.land/apk` holds every recipe that
`lowland/pkgs`, the site and its desktop export, except those that
[apk-repository.ts](scripts/apk-repository.ts) lists as unpublished. A recipe
needs a `description` and a `license` to be packed. After building the site,
`node scripts/apk-repository.ts DIRECTORY` writes the same repository locally.
[apk-sign.ts](scripts/apk-sign.ts) signs its index.

A package file's name includes a hash of its contents and metadata, so a change
to either gives it a new URL. Publishing only adds files, and replaces the
signed index last. Installed machines with an older index can still download
the packages it lists. To roll back, publish the earlier packages again.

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
- `nix run . -- run` builds the `lowland` command and opens a shell in a new
  machine. Run `nix run . -- run --help` for its options.
- Run `pnpm install --frozen-lockfile` once, then `pnpm check` to check the
  workspace and release scripts. This builds the Lowland declarations and
  runs the packaging and bridge unit tests.
- `pnpm --filter=lowland build:images` builds the images the npm package ships
  from [images.ts](packages/lowland/images.ts), without Nix. The package's
  image and command-line tests run it first.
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
  wasmpkgs.musl.override { src = /home/me/src/musl; }
'
```

For toolchain-sized dependencies where a clean rebuild is too slow, work inside
the package's own environment instead: `nix develop .#llvm-toolchain-unwrapped`
gives a shell with the exact compilers and flags, and cmake/ninja keep their
incremental state in your checkout.

## Debugging tips

- Enable DWARF debugging information for a single package with
  `wasmpkgs.busybox.override { stdenv = wasmpkgs.stdenvDebug; }`, or for the
  whole scope by importing `./bootstrap` with `debug = true`.
- Use Chrome DevTools with the
  [DWARF debug extension](https://goo.gle/wasm-debugging-extension)

## Releasing

A workspace package is published to npm iff its `package.json` is not
`"private": true`. `node scripts/packages.ts` prints that set, and the archive
build (`pnpm npm-packages`), the release job, its dry run and the
trusted-publishing setup all read it. Publishing a new package takes two steps:

1. Remove `"private": true` and fill in the npm metadata; `packages.ts` lists
   what's missing.
2. Run `scripts/npm-trust-setup.sh`, which claims the name on npm and trusts
   `ci.yml` to publish it.

Published packages and the private packages they bundle share one version.
Every other workspace package has none. To release, add the changes to
`CHANGELOG.md` under `[Unreleased]`, then run `pnpm release <major|minor|patch>`
on a clean, current `main`. It bumps the versions, dates the changelog section,
and pushes the commit with a `v` tag. The tag's CI run publishes the packages
and creates the GitHub release with the archives attached. Every other run
performs the same steps as a dry run in the "Release dry run" job.
