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

- `distro/default.nix`: the wasm32 package scope. This attrset is the
  product. It imports every package from `distro/by-name/` and defines the
  rest of the scope (the stdenv, build support, JavaScript packages, and
  applications).
- `distro/by-name/<name>/package.nix`: package definitions, written like
  nixpkgs packages against the scope's wasm `stdenv`. Each directory becomes
  the attribute `<name>` with no registration, and holds everything only that
  package uses: patches, test scripts, configuration. Nothing in it refers to
  a path outside it, and it takes every dependency as an argument; the
  `by-name` check enforces both. Upstream source pins generally live in the
  recipe; some packages reuse nixpkgs' source.
- `distro/stdenv/`: how guest code is compiled. `default.nix` is the wasm
  stdenv — nixpkgs' generic stdenv with our fork toolchain behind its
  cc-wrapper; `platform.nix` and `config.site` hold the target's flags and
  autoconf answers; the toolchain assembly and sysroot sit beside them.
- `distro/build-support/`: functions packages call rather than packages:
  `apk` (APK packages and repositories), `image` (`mkImage`), `vm-test` (the
  guest test harness), `rust` (`rustPlatform`), `go` (`buildGoModule`), and
  `node` (the pnpm workspace and Playwright runtime for JavaScript recipes).
  `apk`, `image`, and `go` keep their tests in `tests/`.
- `packages/*`: the JavaScript packages, built and tested with pnpm, and the
  scope's `jsPackages`. Each package's Nix recipe is its `package.nix`, and
  the native artifacts it owns sit beside it: `packages/lowland/agent/` is
  the guest agent (`jsPackages.lowland.agent`) and
  `packages/lowland/test/fixtures/` holds the guest programs its tests
  run.
- `apps/*`: deployables, the scope's `apps`, each with its recipe and the
  artifacts it owns. `apps/site` is low.land, including its root filesystem,
  the `lowland-boot` package, the repository it publishes, and the deployment
  configuration. `apps/bridge-site` is the `*.localhost.low.land` bridge.
- `flake.nix`: pins nixpkgs and instantiates the scope. Its `packages` output
  flattens the scope, `jsPackages`, and `apps` into one namespace, so
  `nix build .#lowland` and `nix build .#site` work.

## Publishing packages

The APK repository publishes every by-name package by default. Opt out with
metadata, not a list:

- Tools that run on the build machine, such as compilers, set
  `meta.badPlatforms = [ lib.systems.inspect.patterns.isWasm ];`.
- Guest programs that are not for users, such as test suites, smoke tests, and
  libraries the stdenv links, set `meta.hydraPlatforms = [ ];`.

A package's own tests are `passthru.tests`. CI builds each one as the flake
check `<package>-check-<test>`.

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
[`go-compat`](distro/by-name/go-compat). Local replacements and checked-in vendor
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
- `nix build .#site && nix run nixpkgs#wrangler -- dev --assets result` builds
  low.land and serves it locally, with the headers it needs, so you can poke it
  with browser devtools.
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

In a fresh checkout, run `pnpm install`, then `pnpm artifacts`, which builds the
kernel and the agent image and copies them into `packages/lowland`. A small
WebAssembly module is a `.wat` file: `pnpm wat` in `packages/lowland` compiles
each to a TypeScript module beside it, `name.wat.ts`, that exports the bytes.
`pnpm check`, `pnpm build` and `pnpm test` do that first; `node --test` does not.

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
