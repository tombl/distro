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
  sourceVersion ? "0",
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
    # images go through mkImage, and only the repositories and their tests
    # index packages directly.
    apk = callPackage ./build-support/apk {
      tools = self.apk-tools-host;
    };

    packages = lib.mapAttrs (_: file: callPackage file { }) byName;

    isPublished =
      package:
      lib.isDerivation package
      && lib.meta.availableOn self.platform.system package
      && (package.meta.hydraPlatforms or null) != [ ];

    # Everything that is not a package: the stdenv, the functions packages
    # call, the repository, and the JavaScript packages and applications built
    # from this repository's own source.
    scope = {
      inherit debug sourceVersion;
      platform = callPackage ./stdenv/platform.nix { };

      # The host's apk-tools, on the guest package's source, so the indexes and
      # images built here are exactly what the guest's apk reads.
      apk-tools-src = self.apk-tools.src;
      apk-tools-host = pkgs.apk-tools.overrideAttrs (_old: {
        version = "3.0.5";
        src = self.apk-tools-src;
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
      inherit (callPackage ./build-support/go { }) buildGoModule goEnv;
      buildGoProgram = callPackage ./build-support/go/program.nix { };

      tests = {
        recurseForDerivations = true;
        go-smoke = callPackage ./build-support/go/tests/smoke { };
        go-ecosystem = callPackage ./build-support/go/tests/ecosystem { };
      };

      rustPlatform = callPackage ./build-support/rust { };
      fetchCrateSource = import ./build-support/rust/fetch-crate-source.nix { inherit pkgs; };

      # Early platform tests boot without the guest agent so a broken SDK
      # cannot hide whether the kernel and libc reached userspace correctly.
      vm-test = callPackage ./build-support/vm-test { inherit (self.jsPackages) kernel; };

      # The image constructor; see build-support/image/default.nix for its
      # arguments. It resolves package dependencies by name against this
      # (final) scope.
      mkImage = callPackage ./build-support/image {
        inherit apk;
        scope = self;
      };

      # The distro's APK repository: every by-name package that runs on the
      # guest, unless its metadata opts out. Build-machine tools are not
      # available on the guest platform (`meta.badPlatforms`); test suites,
      # libraries the stdenv links, and sources set `meta.hydraPlatforms = [ ]`.
      # The site publishes it with its own boot files added.
      repository =
        apk.mkRepository {
          name = "repository";
          description = "Lowland packages";
          packages = lib.filterAttrs (_: isPublished) (lib.mapAttrs (name: _: self.${name}) byName);
        }
        // {
          tests = {
            inherit
              (callPackage ./build-support/apk/tests {
                inherit apk;
                publisher = ../apps/site/scripts/publish-apk-repo.sh;
              })
              install
              publish
              store-references
              userland
              ;
            image-resolver = (callPackage ./build-support/image/tests { }).resolver;
            image-modes = (callPackage ./build-support/image/tests { }).modes;
          };
        };

      node-workspace = callPackage ./build-support/node/workspace.nix { };
      playwright = callPackage ./build-support/node/playwright.nix { };

      # The npm namespace: packages/<name>, built from this repository's own
      # source. Recipes here see these names first, then the scope.
      jsPackages = lib.makeScope self.newScope (js: {
        bytes = js.callPackage ../packages/bytes/package.nix { };
        kernel = js.callPackage ../packages/kernel/package.nix { };
        linux-guest = js.callPackage ../packages/linux-guest/package.nix { };
        lowland-image = js.callPackage ../packages/image/package.nix { };
        lowland = js.callPackage ../packages/lowland/package.nix { };
        # The archives a release publishes to npm, one per published package.
        npm-packages = js.callPackage ./build-support/node/npm-packages.nix { };
        runner = js.callPackage ../packages/runner/package.nix { };
        browser-tests = js.callPackage ../packages/browser-tests/package.nix { };
        # The fixed layout of test assets that scripts/test-assets.ts reads.
        test-assets = js.callPackage ./build-support/node/test-assets.nix {
          inherit (self.apps) site;
        };
      });

      # Deployables: apps/<name>, which see the JavaScript packages too.
      apps = lib.makeScope self.jsPackages.newScope (apps: {
        site = apps.callPackage ../apps/site/package.nix {
          inherit (apk) mkRepository;
        };
        bridge-site = apps.callPackage ../apps/bridge-site/package.nix { };
        docs = apps.callPackage ../apps/docs/package.nix { };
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
