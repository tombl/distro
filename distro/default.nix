# CUTOVER: goes when the last package in it does.
#
# The wasm32 package scope: what recipes start from, the kernel, and their
# tests. Packages are recipes, in packages/lowland/src/pkgs. Here,
# `mkImage` is the one shared image constructor and `vm-test` the shared guest
# test harness.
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
  # scope and no other arguments.
  byName = lib.mapAttrs (name: _: ./by-name + "/${name}/package.nix") (
    lib.filterAttrs (_: type: type == "directory") (builtins.readDir ./by-name)
  );
in

lib.makeScope (scope: lib.callPackageWith ({ inherit lib pkgs; } // scope)) (
  self:
  let
    inherit (self) callPackage;
    # The APK package, repository, and system-install machinery. It is private:
    # images go through mkImage.
    apk = callPackage ./build-support/apk {
      tools = self.apk-tools-host;
    };

    packages = lib.mapAttrs (_: file: callPackage file { }) byName;

    # Everything that is not a package: the stdenv, the functions packages
    # call, and what is built from this repository's own source.
    scope = {
      inherit debug;
      platform = callPackage ./stdenv/platform.nix { };

      apk-tools-host = pkgs.apk-tools.overrideAttrs (_old: {
        version = "3.0.5";
        src = pkgs.fetchzip {
          url = "https://gitlab.alpinelinux.org/alpine/apk-tools/-/archive/b5a31c0d865342ad80be10d68f1bb3d3ad9b0866/apk-tools-b5a31c0d865342ad80be10d68f1bb3d3ad9b0866.tar.gz";
          hash = "sha256-iuJFgsn4yfQYqichMVhnOHFYj+5xPZYnXaCW0ZkKbRU=";
        };
      });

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

      # The compiler runs on the build machine, even when targeting linux/wasm.
      buildPackages = pkgs // {
        inherit (self) go-toolchain;
      };

      rustPlatform = callPackage ./build-support/rust { };
      fetchCrateSource = import ./build-support/rust/fetch-crate-source.nix { inherit pkgs; };

      # Early platform tests boot without the guest agent so a broken SDK
      # cannot hide whether the kernel and libc reached userspace correctly.
      vm-test = callPackage ./build-support/vm-test { };

      # The image constructor; see build-support/image/default.nix for its
      # arguments. It resolves package dependencies by name against this
      # (final) scope.
      mkImage = callPackage ./build-support/image {
        inherit apk;
        scope = self;
      };

      agent = callPackage ../packages/lowland/agent/package.nix { };
      machine = callPackage ../packages/lowland/machine.nix { };
    };

    # One name means one thing: a by-name directory is never redefined here.
    redefined = builtins.attrNames (builtins.intersectAttrs packages scope);
  in
  assert lib.assertMsg (
    redefined == [ ]
  ) "distro/default.nix redefines by-name packages: ${lib.concatStringsSep ", " redefined}";
  packages // scope
)
