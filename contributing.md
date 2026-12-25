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

- `packages/lowland/src/pkgs/<name>/`: the packages, each with its `recipe.ts`,
  its patches, and its tests. `lib/` has what recipes are written with. They
  build in Lowland machines, with Clang and BusyBox from Nix and with each
  other. See [Packages](#packages).
- `distro/default.nix`: the wasm32 package scope, for what Nix still builds: the
  compilers, musl, the kernel, one BusyBox, the Rust toolchain, the SDK, and
  tests of these. It imports every package from `distro/by-name/` and defines
  the rest of the scope (the stdenv, build support, JavaScript packages, and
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
  guest test harness), `rust` (`rustPlatform`), and `node` (the pnpm workspace
  and Playwright runtime for JavaScript recipes). `apk` and `image` keep
  their tests in `tests/`.
- `packages/*`: the JavaScript packages, built and tested with pnpm, and the
  scope's `jsPackages`. Each package's Nix recipe is its `package.nix`, and
  the native artifacts it owns sit beside it: `packages/lowland/agent/` is
  the guest agent (`jsPackages.lowland.agent`) and
  `packages/lowland/test/fixtures/` holds the guest programs its tests
  run.
- `apps/*`: deployables, the scope's `apps`, each with its recipe and the
  artifacts it owns. `apps/site` is low.land, including its root filesystem,
  the `lowland-boot` package, the repository it publishes, and the deployment
  configuration. `build.ts` builds all of these. `apps/bridge-site` is the `*.localhost.low.land` bridge.
- `flake.nix`: pins nixpkgs and instantiates the scope. Its `packages` output
  flattens the scope, `jsPackages`, and `apps` into one namespace, so
  `nix build .#lowland` and `nix build .#site` work.

## Packages

A recipe describes one package: where its source is, what it needs, and the
script that builds it. [zlib's](packages/lowland/src/pkgs/zlib/recipe.ts) is a
short one, and `packages/lowland/src/pkgs/lib/package.ts` describes every
option.

```console
pnpm artifacts                          # once: the kernel, agent and .wat files
node scripts/seed.ts                    # once: Clang and BusyBox
node scripts/build-packages.ts zlib jq  # or every package, without a name
PACKAGES="zlib jq" node --test packages/lowland/test/pkgs.test.ts
```

Results are kept in `.cache/packages`, by everything that went into them, so
only what changed is built again. The output of each step is in
`.cache/packages/logs`.

- The build runs in a machine, so `configure` can run the programs it compiles.
  Answer a test in `lib/stdenv.ts` only if it goes wrong there.
- A package installs into `/`, in the usual directories. Programs are static, so
  a library is a build dependency of the programs that use it, not one they need
  to run. `dependencies` are for data and for programs that it runs.
- Export the recipe from `src/pkgs/index.ts`. That publishes it. The few that
  only build other packages are listed in `apps/site/build.ts`.
- Tests are shell scripts in `tests/`, and `test/pkgs.test.ts` lists what each
  one needs installed.
- After a change to Clang, musl or BusyBox, run `node scripts/seed.ts --pin`.
  Every package is then built again.

## Building and running

- **Stage new files before running any Nix command.** Flakes copy a Git worktree
  through the dirty-tree fetcher, which includes tracked edits but silently
  omits untracked files. Run `git add <new-file>` before `nix build`,
  `nix develop`, `nix fmt`, or `nix flake check`; otherwise a build can pass
  without seeing the file you just added.
- `nix run` builds and starts the system in your terminal. Run
  `nix run . -- --help` for debug flags and host integration options.
- `node apps/site/build.ts deploy && nix run nixpkgs#wrangler -- dev --assets
  deploy/site` builds low.land and serves it locally, with the headers it needs,
  so you can poke it with browser devtools.
- `nix build .#<name>` builds something that Nix still does; `nix flake check`
  builds every VM and formatting check.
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
kernel and the agent image, copies them into `packages/lowland`, and compiles
the `.wat` files. A small WebAssembly module is a `.wat` file: `pnpm wat` in `packages/lowland` compiles
each to a TypeScript module beside it, `name.wat.ts`, that exports the bytes.
`pnpm check`, `pnpm build` and `pnpm test` do that first; `node --test` does not.

## Working on dependencies

A recipe's source is pinned in its `source.json`. For what Nix builds, the
package that owns a source pins it. Override the package's `src`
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
