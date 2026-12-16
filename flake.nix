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
      systems =
        lib.genAttrs
          [
            "x86_64-linux"
            "aarch64-linux"
            "aarch64-darwin"
          ]
          (
            system:
            let
              pkgs = import nixpkgs { inherit system; };
              sourceVersion = toString self.lastModified;
              wasmpkgs = import ./distro { inherit pkgs sourceVersion; };
            in
            {
              inherit pkgs wasmpkgs;
              # Build and check every product, including private tools and fixtures.
              products = wasmpkgs // wasmpkgs.toolchains // wasmpkgs.js // wasmpkgs.tests;
              formatter = self.formatter.${system};
            }
          );
      eachSystem = fn: lib.mapAttrs (_: fn) systems;
      isPackage =
        _name: value:
        lib.isDerivation value || (builtins.isAttrs value && lib.isDerivation (value.package or null));
      packageFrom = _name: value: if lib.isDerivation value then value else value.package;
    in
    {
      # The overridable scope for downstream package definitions.
      legacyPackages = eachSystem ({ wasmpkgs, ... }: wasmpkgs);

      # A shortcut for programs and published artifacts. CI also builds tools and fixtures.
      packages = eachSystem (
        { wasmpkgs, ... }: lib.mapAttrs packageFrom (lib.filterAttrs isPackage (wasmpkgs // wasmpkgs.js))
      );

      checks = eachSystem (
        {
          pkgs,
          wasmpkgs,
          products,
          formatter,
        }:
        import ./checks.nix {
          inherit
            lib
            pkgs
            products
            wasmpkgs
            ;
        }
        // {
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
        { pkgs, products, ... }:
        let
          system = pkgs.stdenv.hostPlatform.system;
          checks = self.checks.${system};
          isHeavy = _name: check: check.ci.heavy or false;
        in
        {
          builds = lib.mapAttrs packageFrom (lib.filterAttrs isPackage products);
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
          ...
        }:
        {
          default = pkgs.mkShellNoCC {
            packages = [
              formatter
              wasmpkgs.toolchains.llvm-toolchain
              pkgs.cmake
              pkgs.ninja
              pkgs.nodejs
              pkgs.pnpm_11
              pkgs.wasm-tools
            ];
            env.sysroot = "${wasmpkgs.toolchains.sysroot}";
          };

          # The porting shell: CC, CXX, CONFIG_SITE, and CMake/Meson cross
          # files target the guest, so ad-hoc builds need no wasm flags.
          sdk = wasmpkgs.sdk.devShell;

          # The deploy shell: sign the apk repository and publish the site to
          # Cloudflare. apk-tools-host is the repo's own apk, so the signed
          # index matches what the wasm client expects.
          ci = pkgs.mkShellNoCC {
            packages = [
              pkgs.jq
              pkgs.rclone
              wasmpkgs.toolchains.apk-tools-host
              pkgs.wrangler
            ];
          };

        }
      );

      apps = eachSystem (
        { pkgs, wasmpkgs, ... }:
        let
          siteDeploy = pkgs.writeShellScript "site-deploy" ''
            set -euo pipefail
            root="$(git rev-parse --show-toplevel)"
            cd "$root"
            chmod -R u+w deploy 2>/dev/null || true
            rm -rf deploy
            cp -rL ${wasmpkgs.site.package} deploy
            chmod -R u+w deploy
            exec ${pkgs.wrangler}/bin/wrangler \
              "$@" --config apps/site/wrangler.toml
          '';
        in
        {
          artifacts = {
            type = "app";
            program = lib.getExe (
              pkgs.writeShellApplication {
                name = "materialize-artifacts";
                runtimeInputs = [ pkgs.coreutils ];
                text = ''
                  if [[ ! -f package.json || ! -d packages/kernel ]]; then
                    echo "artifacts must be materialized from the repository root" >&2
                    exit 1
                  fi
                  test_assets=${wasmpkgs.js.linux-guest.package.checks.tests.assets}
                  install -Dm0644 ${wasmpkgs.toolchains.linux}/vmlinux.wasm packages/kernel/vmlinux.wasm
                  for asset in "$test_assets"/*; do
                    install -Dm0644 "$asset" "packages/linux-guest/$(basename "$asset")"
                  done
                '';
              }
            );
          };

          runner = {
            type = "app";
            program = lib.getExe wasmpkgs.js.runner.package;
          };

          wrangler-deploy = {
            type = "app";
            program = "${pkgs.writeShellScript "wrangler-deploy" ''
              exec ${siteDeploy} deploy "$@"
            ''}";
          };

          wrangler-preview = {
            type = "app";
            program = "${pkgs.writeShellScript "wrangler-preview" ''
              exec ${siteDeploy} versions upload "$@"
            ''}";
          };

          default = self.apps.${pkgs.stdenv.hostPlatform.system}.runner;
        }
      );

    };
}
