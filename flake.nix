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

      # The scope with its namespaces flattened, for the CLI and CI: the
      # distro's packages, the JavaScript packages, and the apps, each by its
      # own name. A name may only mean one thing.
      flatten =
        wasmpkgs:
        let
          sets = [
            wasmpkgs
            wasmpkgs.jsPackages
            wasmpkgs.apps
          ];
          names = lib.concatMap (set: builtins.attrNames (lib.filterAttrs (_: lib.isDerivation) set)) sets;
          duplicates = lib.filter (name: lib.count (other: other == name) names > 1) (lib.unique names);
        in
        assert lib.assertMsg (
          duplicates == [ ]
        ) "wasmpkgs, jsPackages and apps all define ${lib.concatStringsSep ", " duplicates}";
        lib.foldl' (flat: set: flat // set) { } sets;
    in
    {
      # The package scope is the product. It contains non-derivation helpers
      # such as mkImage, hence legacyPackages rather than only the flat
      # packages output.
      legacyPackages = eachSystem (
        { pkgs, ... }:
        import ./distro {
          inherit pkgs;
          sourceVersion = toString self.lastModified;
        }
      );

      # The flattened scope's derivations. Artifacts a package owns hang off
      # it as passthru, so `nix build .#site` builds the site and
      # `nix build .#site.rootfs` its image.
      packages = eachSystem ({ wasmpkgs, ... }: lib.filterAttrs (_: lib.isDerivation) (flatten wasmpkgs));

      checks = eachSystem (
        {
          pkgs,
          wasmpkgs,
          formatter,
        }:
        import ./checks.nix { inherit lib; } (flatten wasmpkgs)
        // import ./templates/checks.nix {
          inherit
            self
            lib
            pkgs
            wasmpkgs
            ;
        }
        // {
          by-name = import ./distro/check-by-name.nix { inherit lib pkgs wasmpkgs; };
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
          description = "A program ported to Linux on WebAssembly, with an image and a Node boot script";
        };
        default = self.templates.port;
      };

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
              wasmpkgs.buildPackages.go-toolchain
              wasmpkgs.llvm-toolchain
              pkgs.cmake
              pkgs.ninja
              pkgs.nodejs_26
              pkgs.pnpm_11
              pkgs.wasm-tools
            ];
            env = wasmpkgs.goEnv // {
              sysroot = "${wasmpkgs.sysroot}";
            };
          };

          # Each language's normal build command targets the guest.
          sdk = wasmpkgs.sdk.devShell;

          # The deploy shell: sign the apk repository and publish the site to
          # Cloudflare. apk-tools-host is the repo's own apk, so the signed
          # index matches what the wasm client expects.
          ci = pkgs.mkShellNoCC {
            packages = [
              pkgs.jq
              pkgs.rclone
              wasmpkgs.apk-tools-host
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
            cp -rL ${wasmpkgs.apps.site} deploy
            chmod -R u+w deploy
            exec ${pkgs.wrangler}/bin/wrangler \
              "$@" --config apps/site/wrangler.toml
          '';
          docsDeploy = pkgs.writeShellScript "docs-deploy" ''
            set -euo pipefail
            root="$(git rev-parse --show-toplevel)"
            cd "$root"
            chmod -R u+w docs-deploy 2>/dev/null || true
            rm -rf docs-deploy
            cp -rL ${wasmpkgs.apps.docs} docs-deploy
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
                  if [[ ! -f package.json || ! -d packages/kernel ]]; then
                    echo "artifacts must be materialized from the repository root" >&2
                    exit 1
                  fi
                  install -Dm0644 ${wasmpkgs.linux}/vmlinux.wasm packages/kernel/vmlinux.wasm
                  install -Dm0644 ${wasmpkgs.jsPackages.lowland-image.rootfs} packages/image/rootfs.erofs
                  install -Dm0644 ${wasmpkgs.jsPackages.lowland-image.builderImage} packages/image/builder.erofs
                  install -Dm0644 ${wasmpkgs.jsPackages.linux-guest.agentInitramfs} packages/linux-guest/agent.cpio
                '';
              }
            );
          };

          runner = {
            type = "app";
            program = lib.getExe wasmpkgs.jsPackages.runner;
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
