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

- [`distro/default.nix`](distro/default.nix) defines `wasmpkgs`, the public
  package scope at `legacyPackages.${system}`. Its `callPackage` supplies
  guest packages and builders by name, `lib` for Nixpkgs helpers and `pkgs`
  for native tools. `stdenv` targets `wasm32-unknown-linux-musl`.
- [`distro/packages/`](distro/packages) holds installable guest packages,
  including their source pins, patches and tests. Programs that share one
  recipe are grouped in [Go](distro/package-sets/go/package.nix)
  and [Rust](distro/package-sets/rust/package.nix).
- [`distro/toolchains/`](distro/toolchains) builds the compilers, kernel,
  sysroot and target stdenv. Customize these through `wasmpkgs.toolchains`.
- [`distro/internal.nix`](distro/internal.nix) wires up the test harness,
  SDK, npm packages and deployment. In-tree packages can request `vm-test`
  to boot their checks. The flake exposes build targets such as
  `.#sdk`, `.#lowland`, `.#repository` and `.#site` through `packages`.
- [`packages/`](packages) holds JavaScript packages built and tested with pnpm.

## Adding a guest package

Create `distro/packages/<name>/package.nix` or add a program to a shared
recipe. This one definition adds `wasmpkgs.<name>`, `nix build .#<name>`
and an entry in the published APK repository. Use a unique name across
these sources. Add runtime coverage to a [VM suite](#vm-tests). Put build-time
checks under `passthru.checks`. Keep test-only
packages in [`distro/tests/`](distro/tests) and register them in
`distro/internal.nix` so they stay out of the repository.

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

## Go packages

Use `buildGoModule` for pure Go and static cgo. For example, this builds
a shell formatter from the same source as Nixpkgs.

```nix
{ buildGoModule, pkgs }:

buildGoModule {
  inherit (pkgs.shfmt) pname version src patches;
  subPackages = [ "cmd/shfmt" ];
  vendorHash = "sha256-6zWmcKrKs0MjsRk+D95AkEH6QztoVYICwHrEuwN3dQA=";
}
```

For a new module, start with `vendorHash = lib.fakeHash;` and use the
hash Nix reports. The builder defaults to `proxyVendor = true` for fetched
dependencies. This hashes the complete offline module proxy, so a hash
from a vendored build will differ. Use `vendorHash = null;` for projects
without dependencies or with a checked-in vendor directory.

The development shell and the builder both target `linux/wasm`. Go checks
the selected modules against `go.sum`, then looks up prepared sources in
[`go-compat`](distro/toolchains/go/compat). Local replacements and checked-in vendor
trees keep their own source. When adding a port, pin the upstream zip and
apply the change there so SDK users get it too.

Set `env.CGO_ENABLED = 1;` to link static C code. Put libraries such as
`zlib` in `buildInputs`. Add a guest check for the installed program.
Use `buildTestBinaries = true;` to compile upstream tests for a guest.

## Building and running

- **Stage new files before running any Nix command.** Flakes copy a Git worktree
  through the dirty-tree fetcher, which includes tracked edits but silently
  omits untracked files. Run `git add <new-file>` before `nix build`,
  `nix develop`, `nix fmt`, or `nix flake check`; otherwise a build can pass
  without seeing the file you just added.
- `nix run` builds and starts the system in your terminal. Run
  `nix run . -- --help` for debug flags and host integration options.
- `nix build .#<pkg>` builds one package. Run `nix flake check` for Nix checks
  and `pnpm test:vm` for the Node VM suites.
- `nix develop .#sdk` opens the [porting shell](distro/sdk/README.md).
  `clang`, `clang++`, `cargo build` and `go build` all target the guest.
  The SDK also configures Autoconf, CMake and Meson.
- Run `pnpm install --frozen-lockfile` once, then `pnpm check` to check the
  workspace and release scripts. This builds the Lowland declarations and
  runs the packaging and bridge unit tests. To run the same checks in a clean
  Linux build, use `nix build .#checks.x86_64-linux.typecheck`.

## VM tests

After `pnpm install --frozen-lockfile`, run `pnpm artifacts` once for the
kernel and bundled disks, then `pnpm --filter=lowland build`. Use Node 26.
The CLI terminal tests also need Python 3.

```sh
pnpm test:vm list
pnpm test:vm basic-init go-programs
pnpm test:vm guest -- --test-name-pattern=loopback
```

Nix builds only the selected fixtures. To repeat a suite without Nix,
export into an empty directory. Keep the built Lowland package and its
assets in the workspace. Rebuild the package after editing its sources.

```sh
fixtures=$(mktemp -d)
pnpm test:vm export "$fixtures" sdk
pnpm test:vm --fixtures "$fixtures" sdk
```

Add the fixture to [test-assets.nix](distro/npm/test-assets.nix) and the
test files and fixture names to [test-suites.json](scripts/test-suites.json).
CI reads the same list. See the [Go programs](distro/package-sets/go/guest.test.ts)
for subtests sharing one guest and [early boot](distro/packages/basic-init/tests/boot.test.ts)
for a test that needs its own PID 1.

## Formatting

Run the repository formatter before sending changes:

```
nix fmt
```

This runs the same formatter set as the flake's formatting check.

## Working on dependencies

Use `package.override { src = …; }` to build a single package from a local
checkout. To replace a dependency throughout the graph, use `overrideScope`.
For example, the following command builds BusyBox with a local musl. Override
the nested toolchain scope so the sysroot and compilers see the same change.

```
nix build --impure --expr '
  let
    distro = builtins.getFlake (toString ./.);
    wasmpkgs = distro.legacyPackages.${builtins.currentSystem};
    custom = wasmpkgs.overrideScope (_: prev: {
      toolchains = prev.toolchains.overrideScope (_: tools: {
        musl = tools.musl.override { src = /home/me/src/musl; };
      });
    });
  in
  custom.busybox
'
```

When a clean rebuild is too slow, work inside the package's own environment.
For example, `nix develop .#llvm-toolchain-unwrapped`
gives a shell with the exact compilers and flags, and cmake/ninja keep their
incremental state in your checkout.

## Debugging tips

- Enable DWARF debugging information for a single package with
  `wasmpkgs.busybox.override { stdenv = wasmpkgs.stdenvDebug; }`, or for the
  whole scope by importing `./distro` with `debug = true`.
- Use Chrome DevTools with the
  [DWARF debug extension](https://goo.gle/wasm-debugging-extension)

## Releasing

A workspace package is published to npm iff its `package.json` is not
`"private": true`. `node scripts/packages.ts` prints that set, and the archive
build (`.#npm-packages`), the release job, its dry run and the trusted-publishing
setup all read it. Publishing a new package takes three steps:

1. Remove `"private": true` and fill in the npm metadata; `packages.ts` lists
   what's missing.
2. Add the package's derivation to the map in `distro/npm/packages.nix`. The
   `npm-packages-check-published-set` check fails until the map matches.
3. Run `scripts/npm-trust-setup.sh`, which claims the name on npm and trusts
   `ci.yml` to publish it.

Published packages and the private packages they bundle share one version.
Every other workspace package has none. To release, add the changes to
`CHANGELOG.md` under `[Unreleased]`, then run `pnpm release <major|minor|patch>`
on a clean, current `main`. It bumps the versions, dates the changelog section,
and pushes the commit with a `v` tag. The tag's CI run publishes the packages
and creates the GitHub release with the archives attached. Every other run
performs the same steps as a dry run in the "Release dry run" job.
