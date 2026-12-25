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
  the disks of the guest tests. It imports every package from
  `distro/by-name/` and defines the rest of the scope (the stdenv, build
  support, JavaScript packages, and applications).
- `distro/by-name/<name>/package.nix`: Nix package definitions, written like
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
  `apk` (APK packages and repositories), `image` (`mkImage`, with its tests in
  `tests/`), `vm-test` (the guest test harness), `rust` (`rustPlatform`), and
  `node` (the pnpm workspace and Playwright runtime for JavaScript recipes).
- `packages/*`: the JavaScript packages, built and tested with pnpm, and the
  scope's `jsPackages`. Each package's Nix recipe is its `package.nix`, and
  the native artifacts it owns sit beside it: `packages/lowland/agent/` is
  the guest agent (`jsPackages.lowland.agent`) and
  `packages/lowland/test/fixtures/` holds the guest programs its tests
  run.
- `apps/*`: deployables. `apps/site` is low.land, including its root
  filesystem, the `lowland-boot` package and the deployment configuration, and
  builds without Nix. `apps/bridge-site` is the `*.localhost.low.land` bridge.
- `flake.nix`: pins nixpkgs and instantiates the scope. Its `packages` output
  flattens the scope, `jsPackages`, and `apps` into one namespace, so
  `nix build .#lowland` and `nix build .#bridge-site` work.

## Publishing packages

The APK repository at `http://assets.low.land/apk/2` has every recipe that
`packages/lowland/src/pkgs/index.ts` exports, each of its extra outputs, such as
`bzip2-dev`, and the site's `lowland-boot`. After building the site,
`node scripts/apk-repository.ts DIRECTORY` writes the same repository locally,
and [apk-sign.ts](scripts/apk-sign.ts) signs its index.

A package file's name includes a hash of its contents and metadata, so a change
to either gives it a new URL. Publishing only adds files, and replaces the
signed index last. Installed machines with an older index can still download
the packages it lists. To roll back, publish the earlier packages again.

When installed machines can't upgrade to the new packages, raise the number in
the address and publish nothing more at the old one, so that they keep working.
`apk/wasm32` has the last packages with programs in `/bin`.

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
- `nix run` builds and starts the system in your terminal. Run
  `nix run . -- --help` for debug flags and host integration options.
- `pnpm --filter=lowland build && pnpm --filter=@lowland/site build` builds
  low.land into `apps/site/dist`, and
  `nix run nixpkgs#wrangler -- dev --assets apps/site/dist` serves it locally,
  with the headers it needs, so you can poke it with browser devtools.
- Recipes start from the Clang and BusyBox that Nix builds. In
  `packages/lowland`, put them in your store once with
  `node ci/packages.ts seed $(nix build --no-link --print-out-paths .#build-seed)`.
  Then `node --test src/pkgs/zlib/tests/zlib.test.ts` builds and tests one
  package, with `LOWLAND_FETCHED` set to that store, `~/.cache/lowland/build`.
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
