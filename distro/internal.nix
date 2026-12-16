# Give in-tree expressions access to the bootstrap tools and test harness.
# Resolve public names through wasmpkgs so dependency overrides apply to
# packages, images and the repository alike.
{
  pkgs,
  wasmpkgs,
  sourceVersion,
}:

let
  inherit (pkgs) lib;
  newScope =
    scope:
    lib.callPackageWith (
      { inherit lib pkgs sourceVersion; } // wasmpkgs.toolchains // wasmpkgs // scope
    );
in
lib.makeScope newScope (
  self:
  let
    inherit (self) callPackage;
  in
  {
    # Keep the names independent of the recursive scope. Import the grouped
    # definitions directly so callPackage's override never becomes a program.
    programs =
      lib.zipAttrsWith
        (
          name: definitions:
          assert lib.assertMsg (
            builtins.length definitions == 1
          ) "multiple definitions of guest package ${name}";
          builtins.head definitions
        )
        [
          (lib.packagesFromDirectoryRecursive {
            directory = ./packages;
            inherit callPackage;
          })
          (import ./package-sets/go/package.nix {
            inherit lib pkgs;
            inherit (wasmpkgs) buildGoModule;
          })
          (import ./package-sets/rust/package.nix {
            inherit lib pkgs;
            inherit (wasmpkgs)
              rustPlatform
              busybox
              ca-certificates
              git
              ;
            inherit (self) vm-test;
          })
        ];

    apk-tools-src = callPackage ./packages/apk-tools/source.nix { };
    apk-tools-host = pkgs.apk-tools.overrideAttrs (_old: {
      version = "3.0.5";
      src = self.apk-tools-src;
    });
    apk = callPackage ./apk { tools = self.apk-tools-host; };
    repository = callPackage ./repository.nix {
      programs = builtins.intersectAttrs self.programs wasmpkgs;
      bootFiles = self.site.bootFiles;
    };

    sdk = callPackage ./sdk/package.nix { };
    # Guest compiler benchmark fixtures; see packages/clang/bench/README.md.
    clang-bench = callPackage ./packages/clang/bench { };
    vm-test = callPackage ./vm-test/package.nix { };
    go-smoke = callPackage ./tests/go-smoke/package.nix { };
    go-ecosystem = callPackage ./tests/go-ecosystem/package.nix { };
    rust-smoke = callPackage ./tests/rust-smoke/package.nix { };
    ltp = callPackage ./tests/ltp/package.nix { };
    kselftests = callPackage ./tests/kselftests/package.nix { };

    guest-agent = callPackage ./guest-agent/package.nix { };
    node-workspace = callPackage ./npm/node-workspace.nix { };
    playwright = callPackage ./npm/playwright.nix { };
    lowland = callPackage ./npm/lowland { };
    npm-packages = callPackage ./npm/packages.nix { };
    runner = callPackage ./npm/runner { };
    browser-tests = callPackage ./npm/browser-tests.nix { };
    test-assets = callPackage ./npm/test-assets.nix { };

    site = callPackage ./site { };
    docs = callPackage ../apps/docs { };
    bridge-site = callPackage ../packages/bridge-site { };
  }
)
