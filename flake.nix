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
              internal = import ./distro/internal.nix { inherit pkgs sourceVersion wasmpkgs; };
            in
            {
              inherit pkgs wasmpkgs internal;
              # Build and check every product, including private tools and fixtures.
              products = wasmpkgs.toolchains // wasmpkgs // internal;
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

      # Keep the flat build interface, including .#sdk and .#site.
      packages = eachSystem (
        { products, ... }: lib.mapAttrs packageFrom (lib.filterAttrs isPackage products)
      );

      checks = eachSystem (
        {
          pkgs,
          wasmpkgs,
          internal,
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
        // import ./templates/checks.nix {
          inherit self lib pkgs;
          inherit (internal) lowland playwright;
        }
        // {
          typecheck = internal.callPackage ./distro/npm/typecheck.nix { };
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

      templates = {
        port = {
          path = ./templates/port;
          description = "Build a Linux program for WebAssembly and run it in Node and the browser";
        };
        default = self.templates.port;
      };

      devShells = eachSystem (
        {
          pkgs,
          wasmpkgs,
          internal,
          formatter,
          ...
        }:
        {
          default = pkgs.mkShellNoCC {
            packages = [
              formatter
              wasmpkgs.toolchains.go-toolchain.package
              wasmpkgs.toolchains.llvm-toolchain
              pkgs.cmake
              pkgs.ninja
              pkgs.nodejs_26
              pkgs.pnpm_11
              pkgs.wasm-tools
            ];
            env = {
              inherit (wasmpkgs.platform.system.go) GOOS GOARCH;
              CGO_ENABLED = "0";
              GOTOOLCHAIN = "local";
              GOWASMPORTS = "${wasmpkgs.toolchains.go-compat.ports}";
              sysroot = "${wasmpkgs.toolchains.sysroot}";
            };
          };

          # Each language's normal build command targets the guest.
          sdk = internal.sdk.devShell;

          # The deploy shell: sign the apk repository and publish the site to
          # Cloudflare. apk-tools-host is the repo's own apk, so the signed
          # index matches what the wasm client expects.
          ci = pkgs.mkShellNoCC {
            packages = [
              pkgs.jq
              pkgs.rclone
              internal.apk-tools-host
              pkgs.wrangler
            ];
          };

        }
      );

      apps = eachSystem (
        { pkgs, internal, ... }:
        let
          siteDeploy = pkgs.writeShellScript "site-deploy" ''
            set -euo pipefail
            root="$(git rev-parse --show-toplevel)"
            cd "$root"
            chmod -R u+w deploy 2>/dev/null || true
            rm -rf deploy
            cp -rL ${internal.site.package} deploy
            chmod -R u+w deploy
            exec ${pkgs.wrangler}/bin/wrangler \
              "$@" --config distro/site/wrangler.toml
          '';
          docsDeploy = pkgs.writeShellScript "docs-deploy" ''
            set -euo pipefail
            root="$(git rev-parse --show-toplevel)"
            cd "$root"
            chmod -R u+w docs-deploy 2>/dev/null || true
            rm -rf docs-deploy
            cp -rL ${internal.docs.package} docs-deploy
            chmod -R u+w docs-deploy
            exec ${pkgs.wrangler}/bin/wrangler \
              "$@" --config apps/docs/wrangler.toml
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
                  if [[ ! -f package.json || ! -d packages/lowland ]]; then
                    echo "artifacts must be materialized from the repository root" >&2
                    exit 1
                  fi
                  ${internal.node-workspace.installBuilt { assets = lib.attrValues internal.lowland.assets; }}
                '';
              }
            );
          };

          runner = {
            type = "app";
            program = lib.getExe internal.runner.package;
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

          docs-wrangler-deploy = {
            type = "app";
            program = "${pkgs.writeShellScript "docs-wrangler-deploy" ''
              exec ${docsDeploy} deploy "$@"
            ''}";
          };

          docs-wrangler-preview = {
            type = "app";
            program = "${pkgs.writeShellScript "docs-wrangler-preview" ''
              exec ${docsDeploy} versions upload "$@"
            ''}";
          };

          default = self.apps.${pkgs.stdenv.hostPlatform.system}.runner;
        }
      );

    };
}
