# What Nix builds: the compiler with its libc, the kernel, the guest agent and
# one BusyBox, then the two seeds made of them. Recipes in
# packages/lowland/src/pkgs build everything else from the seeds.
#
# Dependency provenance is explicit: build-platform packages come from `pkgs.*`,
# wasm packages come from the scope by bare name. Inside the scope, `stdenv`
# targets wasm32-unknown-linux-musl, so a package written for this scope looks
# exactly like a nixpkgs package.
{
  pkgs,
  debug ? false,
}:

let
  inherit (pkgs) lib;

  # Every by-name/<name>/package.nix is the attribute <name>, called with the
  # scope and no other arguments. A package directory holds everything only it
  # uses and refers to nothing outside itself; the by-name check enforces that.
  byName = lib.mapAttrs (name: _: ./by-name + "/${name}/package.nix") (
    lib.filterAttrs (_: type: type == "directory") (builtins.readDir ./by-name)
  );
in

lib.makeScope (scope: lib.callPackageWith ({ inherit lib pkgs; } // scope)) (
  self:
  let
    inherit (self) callPackage;
  in
  lib.mapAttrs (_: file: callPackage file { }) byName
  // {
    inherit debug;
    by-name = byName;
    platform = callPackage ./stdenv/platform.nix { };

    # The toolchain assembly. The compilers, libc, and runtimes it combines
    # build with the build platform's stdenv and explicit flags, because they
    # exist to produce the wasm stdenv below; they must not consume it.
    llvm-toolchain = callPackage ./stdenv/llvm-toolchain.nix { };
    sysroot-base = callPackage ./stdenv/sysroot-base.nix { };
    sysroot = callPackage ./stdenv/sysroot.nix { };

    # The wasm stdenv: nixpkgs' generic stdenv with a cc-wrapped fork
    # toolchain and wasm32-unknown-linux-musl as the host platform. Packages
    # built with it are ordinary nixpkgs-style packages.
    stdenv = if debug then self.stdenvDebug else self.stdenvRelease;
    # Imported rather than callPackaged: callPackage's makeOverridable would
    # shadow the stdenv's own `.override`, which the debug adapter needs.
    stdenvRelease = import ./stdenv {
      inherit pkgs;
      inherit (self) platform llvm-toolchain sysroot;
    };
    stdenvDebug = pkgs.stdenvAdapters.keepDebugInfo self.stdenvRelease;

    rustPlatform = callPackage ./build-support/rust { };
    fetchCrateSource = import ./build-support/rust/fetch-crate-source.nix { inherit pkgs; };

    guest-agent = callPackage ./guest-agent.nix { };
    build-seed = callPackage ./seed.nix { };
    rust-seed = callPackage ./rust-seed.nix { };
  }
)
