{
  pkgs,
  display,
  callPackage,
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
  pico = pkgs.fetchFromGitHub {
    owner = "h2o";
    repo = "picohttpparser";
    rev = "dd573d8fa9264c646a400e96ce9f07dea6f156e4";
    hash = "sha256-EMp39F08yE4xwj/z4SKPvh1Crccdvmul/3asU4rwAhs=";
  };
  server = callPackage ./terminal/terminal.nix { inherit pico; };
  fileServer = command: callPackage ./lib/server.nix { inherit pico command; };
  page = name: "cp -r --no-preserve=mode ${web}/${name} $out/usr/share/";
  application =
    name: depends: build:
    package name ([ "view" ] ++ depends) ''
      mkdir -p $out/usr/{bin,share}
      ${page name}
      cp ${fileServer name}/usr/bin/${name} $out/usr/bin/
      sed -n '1,25p' ${pico}/picohttpparser.c > $out/usr/share/${name}/LICENSE.pico
      ${build}
    '';
  desktop = name: ''
    install -Dm644 ${./. + "/${name}"} $out/usr/share/applications/${baseNameOf name}
  '';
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
  terminal = package "terminal" [ "window-client" "busybox" ] ''
    ${desktop "terminal/land.low.Terminal.desktop"}
    cp -r ${server}/. $out/
    chmod u+w $out/usr/share $out/usr/share/terminal $out/usr/bin
    ${page "terminal"}
  '';
  installer = application "installer" [ "busybox" ] (desktop "installer/land.low.Installer.desktop");
  edit = application "edit" [ ] (desktop "edit/land.low.Edit.desktop");
  preview = application "preview" [ "busybox" ] ''
    ${desktop "preview/land.low.Preview.desktop"}
    install -Dm755 ${./preview/launch} $out/usr/lib/preview/launch
    install -m755 ${./preview/table} $out/usr/bin/table
  '';
  files = application "files" [
    "busybox"
    "desktop-entries"
    "preview"
    "edit"
    "terminal"
  ] (desktop "files/land.low.Files.desktop");
  pick = application "pick" [ ] "";
  plot = application "plot" [ ] "";
  desktop = package "desktop-entries" [ "busybox" ] ''
    install -Dm644 ${./lib/desktop.sh} $out/usr/share/lowland/desktop.sh
    install -Dm755 ${./open} $out/usr/bin/xdg-open
  '';
  open = package "open" [ "preview" "files" "desktop-entries" ] ''
    mkdir -p $out/usr/bin
    ln -s xdg-open $out/usr/bin/open
  '';
  workspace = package "workspace" [ "terminal" "desktop-entries" ] ''
    install -Dm755 ${./workspace/applications.cgi} $out/www/cgi-bin/applications
    install -Dm755 ${./workspace/workspace} $out/usr/bin/workspace
    cp -r --no-preserve=mode ${web}/workspace $out/www/
  '';
  packages = application "packages" [
    "apk-tools"
    "desktop-entries"
  ] (desktop "packages/land.low.Packages.desktop");
  processes = application "processes" [ ] (desktop "processes/land.low.Processes.desktop");
}
