# CUTOVER: goes when the last Nix job in CI does.
{
  description = "Packages for Linux on WebAssembly";

  inputs.nixpkgs.url = "github:nixos/nixpkgs/nixos-unstable";

  nixConfig = {
    extra-substituters = [ "https://linuxwasm.cachix.org" ];
    extra-trusted-public-keys = [
      "linuxwasm.cachix.org-1:+z2SehaESo/3sYp7afTgyXBHUkSj/Y+BokzAkWZEmeM="
    ];
  };

  outputs =
    { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;
      eachSystem =
        fn:
        lib.genAttrs
          [
            "x86_64-linux"
            "aarch64-linux"
            "aarch64-darwin"
          ]
          (
            system:
            fn {
              pkgs = import nixpkgs { inherit system; };
              wasmpkgs = self.legacyPackages.${system};
              formatter = self.formatter.${system};
            }
          );
    in
    {
      # The scope contains helpers such as mkImage, hence legacyPackages rather
      # than only packages.
      legacyPackages = eachSystem (
        { pkgs, ... }:
        import ./distro { inherit pkgs; }
      );

      packages = eachSystem ({ wasmpkgs, ... }: lib.filterAttrs (_: lib.isDerivation) wasmpkgs);

      checks = eachSystem (
        {
          pkgs,
          wasmpkgs,
          formatter,
        }:
        import ./checks.nix { inherit lib; } wasmpkgs
        // wasmpkgs.vm-test.tests
        // {
          image-modes = (wasmpkgs.callPackage ./distro/build-support/image/tests { }).modes;
          image-resolver = (wasmpkgs.callPackage ./distro/build-support/image/tests { }).resolver;
          formatting = pkgs.runCommand "treefmt-check" { nativeBuildInputs = [ formatter ]; } ''
            cp -r ${self} tree
            chmod -R u+w tree
            cd tree
            treefmt --ci
            touch $out
          '';
        }
      );

      # All validations remain conventional flake checks. This view only gives
      # CI enough semantic information to isolate scheduler-sensitive checks;
      # derivations opt in with passthru.ci.heavy rather than naming conventions.
      ciJobs = eachSystem (
        { pkgs, ... }:
        let
          system = pkgs.stdenv.hostPlatform.system;
          checks = self.checks.${system};
          isHeavy = _name: check: check.ci.heavy or false;
        in
        {
          builds = self.packages.${system};
          checks = lib.filterAttrs (name: check: !(isHeavy name check)) checks;
          heavyChecks = lib.filterAttrs isHeavy checks;
        }
      );

      formatter = eachSystem ({ pkgs, ... }: import ./formatter.nix { inherit pkgs; });

      devShells = eachSystem (
        {
          pkgs,
          wasmpkgs,
          formatter,
        }:
        {
          default = pkgs.mkShellNoCC {
            packages = [
              formatter
              wasmpkgs.llvm-toolchain
              pkgs.cmake
              pkgs.ninja
              pkgs.nodejs_26
              pkgs.pnpm_11
              pkgs.wasm-tools
            ];
            env.sysroot = "${wasmpkgs.sysroot}";
          };

          # The porting shell: CC, CXX, CONFIG_SITE, and CMake/Meson cross
          # files target the guest, so ad-hoc builds need no wasm flags.
          sdk = wasmpkgs.sdk.devShell;
        }
      );

      apps = eachSystem (
        { pkgs, wasmpkgs, ... }:
        {
          artifacts = {
            type = "app";
            program = lib.getExe (
              pkgs.writeShellApplication {
                name = "materialize-artifacts";
                runtimeInputs = [ pkgs.coreutils ];
                text = ''
                  if [[ ! -f package.json || ! -d packages/lowland ]]; then
                    echo "artifacts must be materialized from the repository root" >&2
                    exit 1
                  fi
                  install -Dm0644 ${wasmpkgs.linux}/vmlinux.wasm packages/lowland/vmlinux.wasm
                  install -Dm0644 ${wasmpkgs.agent.initramfs} packages/lowland/agent.cpio
                '';
              }
            );
          };
        }
      );

    };
}
