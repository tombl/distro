# The wasm32 package scope. This attrset is the product: consumers import it,
# build their own packages with `callPackage`, and replace or extend members
# with `overrideScope`. Product-owned artifacts are nested under their owner;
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
    # The APK package, repository, and system-install machinery. It is private:
    # images go through mkImage, and only the tests index packages directly.
    apk = callPackage ./build-support/apk {
      tools = self.apk-tools-host;
    };

    packages = lib.mapAttrs (_: file: callPackage file { }) byName;

    # Everything that is not a package: the stdenv, the functions packages
    # call, and the JavaScript packages and applications built from this
    # repository's own source.
    scope = {
      inherit debug;
      platform = callPackage ./stdenv/platform.nix { };

      # The recipes of the guest's packages, which share patches with the few
      # that Nix still builds as well.
      recipes = ../packages/lowland/src/pkgs;

      # The host's apk-tools, on the source of the guest's recipe, so the
      # images and signed indexes made here are exactly what the guest's apk
      # reads.
      apk-tools-host =
        pkgs.apk-tools.overrideAttrs (_old: {
          version = "3.0.5";
          src = pkgs.fetchzip {
            url = "https://gitlab.alpinelinux.org/alpine/apk-tools/-/archive/b5a31c0d865342ad80be10d68f1bb3d3ad9b0866/apk-tools-b5a31c0d865342ad80be10d68f1bb3d3ad9b0866.tar.gz";
            hash = "sha256-iuJFgsn4yfQYqichMVhnOHFYj+5xPZYnXaCW0ZkKbRU=";
          };
        })
        // {
          tests = {
            inherit
              (callPackage ./build-support/apk/tests {
                inherit apk;
                publisher = ../apps/site/scripts/publish-apk-repo.sh;
              })
              publish
              store-references
              ;
            image-modes = (callPackage ./build-support/image/tests { }).modes;
            image-resolver = (callPackage ./build-support/image/tests { }).resolver;
          };
        };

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

      # Early platform tests boot without the guest agent so a broken SDK
      # cannot hide whether the kernel and libc reached userspace correctly.
      vm-test = callPackage ./build-support/vm-test { inherit (self.jsPackages.lowland) machine; };

      # The image constructor; see build-support/image/default.nix for its
      # arguments. It resolves package dependencies by name against this
      # (final) scope.
      mkImage = callPackage ./build-support/image {
        inherit apk;
        scope = self;
      };

      node-workspace = callPackage ./build-support/node/workspace.nix { };
      playwright = callPackage ./build-support/node/playwright.nix { };

      # The npm namespace: packages/<name>, built from this repository's own
      # source. Recipes here see these names first, then the scope.
      jsPackages = lib.makeScope self.newScope (js: {
        lowland = js.callPackage ../packages/lowland/package.nix { };
        runner = js.callPackage ../packages/runner/package.nix { };
        browser-tests = js.callPackage ../packages/browser-tests/package.nix { };
        # The fixed layout of test assets that scripts/test-assets.ts reads.
        test-assets = js.callPackage ./build-support/node/test-assets.nix {
          inherit (self.apps) site;
        };
      });

      # Deployables: apps/<name>, which see the JavaScript packages too.
      apps = lib.makeScope self.jsPackages.newScope (apps: {
        site = apps.callPackage ../apps/site/package.nix { };
        bridge-site = apps.callPackage ../apps/bridge-site/package.nix { };
      });
    };

    # One name means one thing: a by-name directory is never redefined here.
    redefined = builtins.attrNames (builtins.intersectAttrs packages scope);
  in
  assert lib.assertMsg (
    redefined == [ ]
  ) "distro/default.nix redefines by-name packages: ${lib.concatStringsSep ", " redefined}";
  packages // scope
)
