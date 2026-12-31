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

- `packages/lowland/src/pkgs/<name>`: the packages. Each directory holds a
  recipe, `recipe.ts`, with its patches and tests, and
  [index.ts](packages/lowland/src/pkgs/index.ts) exports every recipe. See
  [Package recipes](docs/packages.md).
- `distro/default.nix`: the wasm32 package scope that Nix builds: the
  toolchain, the kernel, the Clang and BusyBox that recipes start from, and
  the disks of the kernel's tests. It imports every package from
  `distro/by-name/` and defines the rest of the scope. The first line of each
  part says what has to happen before it can go.
- `distro/by-name/<name>/package.nix`: Nix package definitions, written like
  nixpkgs packages against the scope's wasm `stdenv`. Each directory becomes
  the attribute `<name>` with no registration, and holds everything only that
  package uses: patches, test scripts, configuration.
- `distro/stdenv/`: how guest code is compiled. `default.nix` is the wasm
  stdenv — nixpkgs' generic stdenv with our fork toolchain behind its
  cc-wrapper; `platform.nix` and `config.site` hold the target's flags and
  autoconf answers; the toolchain assembly and sysroot sit beside them.
- `distro/build-support/`: functions packages call rather than packages:
  `apk` (APK packages and repositories), `image` (`mkImage`, with its tests in
  `tests/`), `vm-test` (the guest test harness) and `rust` (`rustPlatform`).
- `packages/*`: the JavaScript packages, built and tested with pnpm.
  `packages/lowland/agent/` is the guest agent, which Nix builds. They import
  the library from its source, by the names it exports. A package's tests
  declare the disks they boot in a `disks.ts` beside them.
- `apps/*`: deployables. `apps/site` is low.land, including its root
  filesystem, the package repository with the `lowland-boot` package, and the
  deployment configuration. `apps/bridge-site` is the `*.localhost.low.land` bridge.
- `flake.nix`: pins nixpkgs and instantiates the scope.

## Publishing packages

The APK repository at `http://assets.low.land/apk` has every recipe that
`packages/lowland/src/pkgs/index.ts` exports, each of its extra outputs, such as
`bzip2-dev`, and the site's `lowland-boot`. After building the site,
`pnpm --filter=@lowland/site repository` writes the same repository to
`apps/site/repository`, and [sign.ts](apps/site/sign.ts) signs its index.

A package file's name includes a hash of its contents and metadata, so a change
to either gives it a new URL. Publishing only adds files, and replaces the
signed index last. Installed machines with an older index can still download
the packages it lists. To roll back, publish the earlier packages again.

## Nix package outputs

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
- In a fresh checkout, run `pnpm install`, then `pnpm artifacts`, which builds
  the kernel and the guest agent and copies them into `packages/lowland`.
- Recipes start from the Clang and BusyBox that Nix builds. Put them in your
  store once with
  `node packages/lowland/ci/packages.ts seed $(nix build --no-link --print-out-paths .#build-seed)`.
  Then `pnpm lowland build lowland/pkgs zlib` builds a package, and in
  `packages/lowland`, `node --test src/pkgs/zlib/tests/zlib.test.ts` tests it.
  Builds are kept in `~/.cache/lowland/build`, and tests use them. What no build
  has used for 30 days is deleted, the seeds too.
- In `packages/lowland`, `node --test test/conformance/conformance.test.ts` runs
  musl's libc-test, the Open POSIX Test Suite and LTP's system call tests.
  `expected.txt` beside it lists those that don't pass, and why. When a fix makes
  one pass, delete it from the list. `--test-name-pattern=ltp/fcntl` runs only
  the tests of that name.
- `pnpm runner` starts a system in your terminal. `pnpm runner --help` lists
  debug flags and host integration options.
- `pnpm --filter=@lowland/site build` builds low.land into `apps/site/dist`.
  In `apps/site`, `pnpm vite preview` serves that, and `pnpm dev` serves the
  source, both with the headers that the site needs.
- `nix flake check` builds every VM and formatting check that Nix has.
- `nix develop .#sdk` is a shell for porting outside Nix: `$CC`, `$CXX`,
  `./configure`, CMake, and `meson setup --cross-file wasm32-unknown-linux-musl`
  all target the guest with no extra flags.

## Formatting

Run the repository formatter before sending changes:

```
nix fmt
```

This runs the same formatter set as the flake's formatting check. In
`packages/lowland` it also checks the style:

- `snake_case` for names that only the library uses, `camelCase` for names
  that its users see. The check covers variables, functions, parameters and
  `#private` names; it cannot tell which other members are public.
- `#private` members, not the `private` keyword, and only TypeScript syntax
  that can be erased.
- No `@internal` tags. Code that is not public is not exported.

`src/platform.ts` is the only file in the library that knows whether it runs in
a browser or in Node. Tests are next to the code they test; most of them boot a
machine and use the public API.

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
  whole scope by importing `./distro` with `debug = true`.
- Use Chrome DevTools with the
  [DWARF debug extension](https://goo.gle/wasm-debugging-extension)
