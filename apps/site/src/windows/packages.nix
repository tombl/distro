{
  pkgs,
  display,
  node-workspace,
  sourceVersion,
}:
let
  inherit (pkgs) lib;
  # The browser side of every app, as plain Node builds it in a checkout.
  web = pkgs.stdenvNoCC.mkDerivation {
    name = "window-web";
    src =
      lib.sourceFilesBySuffices
        (node-workspace.source [
          "apps/site/scripts/windows.ts"
          "apps/site/src/display/display.ts"
          "apps/site/src/windows"
        ])
        [
          ".css"
          ".html"
          ".json"
          ".ts"
          ".yaml"
        ];
    pnpmDeps = node-workspace.deps;
    nativeBuildInputs = [
      pkgs.nodejs_26
      pkgs.pnpmConfigHook
      node-workspace.pnpm
    ];
    buildPhase = "node apps/site/scripts/windows.ts $out";
    dontInstall = true;
  };
  package =
    name: depends: build:
    pkgs.runCommand "${name}-0.${sourceVersion}" {
      passthru.apk = { inherit name depends; };
    } build;
in
{
  client = package "window-client" [ "view" ] ''
    mkdir -p $out
    cp -r --no-preserve=mode ${web}/www $out/
    install -Dm644 ${display}/display.js $out/www/display/display.js
  '';
  workspace = package "workspace" [ "terminal" "desktop-entries" ] ''
    install -Dm755 ${./workspace/applications.cgi} $out/www/cgi-bin/applications
    install -Dm755 ${./workspace/workspace} $out/usr/bin/workspace
    cp -r --no-preserve=mode ${web}/workspace $out/www/
  '';
}
