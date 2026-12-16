# One overridable package set. Directory discovery and grouped manifests
# both contribute ordinary attributes, so overrides reach their dependants.
{
  pkgs,
  debug ? false,
  sourceVersion ? "0",
}:

let
  inherit (pkgs) lib;
in
lib.makeScope (scope: lib.callPackageWith ({ inherit lib pkgs; } // scope)) (
  self:
  let
    # In-tree recipes also receive build inputs and test helpers by name.
    # Downstream callPackage only supplies attributes of the public set.
    callPackage = lib.callPackageWith (
      {
        inherit lib pkgs sourceVersion;
      }
      // self.toolchains
      // self.js
      // self.tests
      // self
      // {
        inherit apk callPackage;
      }
    );
    apk = callPackage ./apk { tools = self.toolchains.apk-tools-host; };
    programs = lib.packagesFromDirectoryRecursive {
      directory = ./packages;
      inherit callPackage;
    };
  in
  programs
  // {
    inherit debug;
    platform = self.callPackage ./toolchains/platform.nix { };
    toolchains = import ./toolchains {
      inherit pkgs;
      inherit (self) debug platform stdenv;
    };

    # Keep stdenv's own override for the debug adapter. callPackage would
    # replace it with an override of the arguments to stdenv.nix.
    stdenvRelease = import ./toolchains/stdenv.nix {
      inherit pkgs;
      inherit (self) platform;
      inherit (self.toolchains) llvm-toolchain sysroot;
    };
    stdenvDebug = pkgs.stdenvAdapters.keepDebugInfo self.stdenvRelease;
    stdenv = if self.debug then self.stdenvDebug else self.stdenvRelease;
    inherit (self.toolchains) rustPlatform;

    mkApk = apk.packageFrom;
    mkImage = callPackage ./image { scope = self; };

    sdk = callPackage ./sdk/package.nix { };
    site = callPackage ../apps/site { };
    guest-agent = callPackage ./guest-agent/package.nix { };

    js = {
      node-workspace = callPackage ./npm/node-workspace.nix { };
      bytes = callPackage ../packages/bytes { };
      kernel = callPackage ../packages/kernel { };
      linux-guest = callPackage ../packages/linux-guest { };
      runner = callPackage ../packages/runner { };
      bridge-site = callPackage ../packages/bridge-site { };
    };

    tests = {
      vm-test = callPackage ./vm-test/package.nix { };
      rust-cli-matrix = callPackage ./tests/rust-cli-matrix/package.nix { };
      rust-smoke = callPackage ./tests/rust-smoke/package.nix { };
      ltp = callPackage ./tests/ltp/package.nix { };
      kselftests = callPackage ./tests/kselftests/package.nix { };
      playwright = callPackage ./npm/playwright.nix { };
      browser-tests = callPackage ../packages/browser-tests { };
    };

    repository =
      let
        apkChecks = callPackage ./apk/checks.nix { };
        imageChecks = callPackage ./image/checks.nix { };
      in
      callPackage ./repository.nix { bootFiles = self.site.bootFiles; }
      // {
        checks = {
          inherit (apkChecks)
            install
            publish
            store-references
            userland
            ;
          image-resolver = imageChecks.resolver;
        };
      };
  }
)
