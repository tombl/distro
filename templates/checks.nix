# Instantiates each template against this flake, in place of its `lowland`
# input, and proves the result works the way its README says it does.
{
  self,
  lib,
  pkgs,
  wasmpkgs,
}:

let
  system = pkgs.stdenv.hostPlatform.system;

  instantiate =
    path:
    let
      flake = import (path + "/flake.nix");
      outputs = flake.outputs {
        self = outputs // {
          outPath = path;
        };
        lowland = self;
      };
    in
    outputs;

  port = instantiate ./port;
  apk = port.packages.${system}.apk;
  image = port.packages.${system}.image;

  # The template's own boot script, resolving the packages it would install
  # from npm to the ones this flake builds.
  portBoot =
    pkgs.runCommand "template-port-boot"
      {
        nativeBuildInputs = [ pkgs.nodejs_26 ];
        passthru.ci.heavy = true;
      }
      ''
        cp ${./port/boot.mjs} boot.mjs
        cp ${./port/hello.mjs} hello.mjs
        cp ${./port/package.json} package.json
        mkdir -p node_modules
        cp -r ${wasmpkgs.jsPackages.lowland} node_modules/lowland
        mkdir public
        ln -s ${image} public/hello.erofs
        timeout --kill-after=5 300 node boot.mjs > output
        cat output
        grep -qx 'Hello from Linux on wasm!' output

        # An embedder who only receives the APK can build an image offline.
        # Include no shell or default image that could supply a different hello.
        cli=node_modules/lowland/dist/cli/cli.js
        timeout --kill-after=5 300 node "$cli" image -p ${apk}/${apk.filename} -o standalone.erofs
        timeout --kill-after=5 300 node boot.mjs standalone.erofs > standalone
        cmp output standalone
        mkdir $out
      '';
in
lib.optionalAttrs (port.packages ? ${system}) {
  template-port-boot = portBoot;
  template-port-browser = wasmpkgs.playwright.mkCheck {
    name = "template-port-browser";
    package = "@lowland/browser-tests";
    directory = "packages/browser-tests";
    config = "port.config.ts";
    browser = "chromium";
    paths = [
      "templates/port"
      "distro/build-support/vm-test/protocol.ts"
    ];
    built.lowland = wasmpkgs.jsPackages.lowland.dist;
    assets = pkgs.linkFarm "port-assets" {
      "hello.erofs" = image;
      lowland = wasmpkgs.jsPackages.lowland;
    };
    setup = ''
      # Mirror npm install and the out-link from nix build in a fresh project.
      mkdir -p templates/port/node_modules
      cp -r "$LOWLAND_TEST_ASSETS/lowland/." templates/port/node_modules/lowland
      ln -s "$PWD/packages/browser-tests/node_modules/vite" templates/port/node_modules/vite
      ln -s "$LOWLAND_TEST_ASSETS/hello.erofs" templates/port/public/hello.erofs
    '';
  };
}
