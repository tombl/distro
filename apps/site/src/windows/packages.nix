{
  pkgs,
  display,
  callPackage,
  node-workspace,
  sourceVersion,
}:
let
  inherit (pkgs) lib;
  bundle =
    folder: entry:
    pkgs.stdenvNoCC.mkDerivation {
      name = "window-${entry}";
      src = node-workspace.source [
        "apps/site/src/windows/${folder}/${entry}.ts"
        "apps/site/src/windows/lib/source.ts"
        "apps/site/src/windows/lib/filetype.ts"
        "apps/site/src/windows/lib/table.ts"
        "apps/site/src/windows/lib/listbox.ts"
        "apps/site/src/windows/lib/menu.ts"
        "apps/site/src/windows/lib/inline.ts"
        "apps/site/src/windows/window.ts"
        "apps/site/src/windows/commands.ts"
        "apps/site/src/windows/palette.ts"
        "apps/site/src/windows/licenses.mjs"
        "apps/site/src/display/display.ts"
      ];
      pnpmDeps = node-workspace.deps;
      nativeBuildInputs = [
        pkgs.nodejs_26
        pkgs.pnpmConfigHook
        node-workspace.pnpm
        pkgs.esbuild
      ];
      buildPhase = ''
        esbuild apps/site/src/windows/${folder}/${entry}.ts --bundle --minify --format=esm --outfile=${entry}.js --metafile=inputs.json
        node apps/site/src/windows/licenses.mjs > LICENSES
      '';
      installPhase = ''
        mkdir -p $out
        cp ${entry}.js LICENSES $out/
      '';
    };
  editor = bundle "edit" "edit";
  reader = bundle "preview" "reader";
  pico = pkgs.fetchFromGitHub {
    owner = "h2o";
    repo = "picohttpparser";
    rev = "dd573d8fa9264c646a400e96ce9f07dea6f156e4";
    hash = "sha256-EMp39F08yE4xwj/z4SKPvh1Crccdvmul/3asU4rwAhs=";
  };
  marked = pkgs.fetchurl {
    url = "https://registry.npmjs.org/marked/-/marked-17.0.1.tgz";
    hash = "sha512-boeBdiS0ghpWcSwoNm/jJBwdpFaMnZWRzjA6SkUMYb40SVaN1x7mmfGKp0jvexGcx+7y2La5zRZsYFZI6Qpypg==";
  };
  dsv = pkgs.fetchurl {
    url = "https://registry.npmjs.org/d3-dsv/-/d3-dsv-3.0.1.tgz";
    hash = "sha512-UG6OvdI5afDIFP9w4G0mNq50dSOsXHJaRE8arAS5o9ApWnIElp8GZw1Dun8vP8OyHOZ/QJUKUJwxiiCCnUwm+Q==";
  };
  phosphor = pkgs.fetchurl {
    url = "https://registry.npmjs.org/@phosphor-icons/core/-/core-2.1.1.tgz";
    hash = "sha512-v4ARvrip4qBCImOE5rmPUylOEK4iiED9ZyKjcvzuezqMaiRASCHKcRIuvvxL/twvLpkfnEODCOJp5dM4eZilxQ==";
  };
  # Only referenced SVGs enter the image. Each app can serve its CSS on its own origin.
  theme = pkgs.runCommand "window-theme.css" { } ''
    cat ${./theme.css} ${./lib/rows.css} ${./lib/menu.css} ${styles}/palette.css > $out
  '';
  styles = pkgs.runCommand "window-styles" { } ''
    tar -xzf ${phosphor} package/assets/regular package/LICENSE
    ln -s package/assets/regular ph
    cp ${./palette.css} palette.css
    cp ${./icons.css} icons.css
    cp ${./lib/source.css} source.css
    cp ${./lib/table.css} table.css
    cp ${./terminal/return.css} return.css
    ${pkgs.esbuild}/bin/esbuild *.css --bundle --loader:.svg=dataurl --minify --outdir=$out
    cp package/LICENSE $out/LICENSE.phosphor
  '';
  server = callPackage ./terminal/terminal.nix { inherit pico; };
  fileServer = command: callPackage ./lib/server.nix { inherit pico command; };
  # Inline trusted build inputs at named comment lines. Each app serves
  # its own assets, including when embedded under another guest origin.
  document =
    name: assets:
    let
      insert = label: file: "-e '/${lib.escapeRegex label}/ {
  r ${file}
  d
}'";
      flags = lib.mapAttrsToList insert (assets // { "theme.css" = theme; });
    in
    ''
      sed ${lib.concatStringsSep " " flags} ${./. + "/${name}/index.html"} > $out/usr/share/${name}/index.html
    '';
  # Only the editor and reader need the npm workspace. Keep unrelated
  # site pages and documentation out of these apps' build inputs.
  sources = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../display/display.ts
      (lib.fileset.fileFilter (file: file.hasExt "ts") ./.)
    ];
  };
  frontend = name: ''
    ${pkgs.esbuild}/bin/esbuild ${sources}/windows/${name}/${name}.ts \
      --bundle --minify --format=esm --outfile=app.js
  '';
  application =
    name: depends: build:
    package name ([ "view" ] ++ depends) ''
      mkdir -p $out/usr/{bin,share/${name}}
      cp ${styles}/LICENSE.phosphor $out/usr/share/${name}/
      cp ${fileServer name}/usr/bin/${name} $out/usr/bin/
      sed -n '1,25p' ${pico}/picohttpparser.c > $out/usr/share/${name}/LICENSE.pico
      ${build}
    '';
  tool =
    name: depends: application name depends (frontend name + document name { "app.js" = "app.js"; });
  scripts = pkgs.runCommand "window-scripts" { } ''
    cd ${sources}/windows
    ${pkgs.esbuild}/bin/esbuild window.ts --bundle --external:../display/display.js --format=esm --outfile=$out/window.js
    ${pkgs.esbuild}/bin/esbuild palette.ts icons.ts lib/listbox.ts lib/table.ts lib/menu.ts lib/inline.ts workspace/*.ts --outbase=. --format=esm --outdir=$out
  '';
  desktop = name: ''
    install -Dm644 ${./. + "/${name}"} $out/usr/share/applications/${baseNameOf name}
  '';
  package =
    name: depends: build:
    pkgs.runCommand "${name}-0.${sourceVersion}" {
      passthru.apk = { inherit name depends; };
    } build;
  # Same releases as apps/site, served directly by the guest.
  xterm = pkgs.fetchurl {
    url = "https://registry.npmjs.org/@xterm/xterm/-/xterm-6.0.0.tgz";
    hash = "sha512-TQwDdQGtwwDt+2cgKDLn0IRaSxYu1tSUjgKarSDkUM0ZNiSRXFpjxEsvc/Zgc5kq5omJ+V0a8/kIM2WD3sMOYg==";
  };
  fit = pkgs.fetchurl {
    url = "https://registry.npmjs.org/@xterm/addon-fit/-/addon-fit-0.11.0.tgz";
    hash = "sha512-jYcgT6xtVYhnhgxh3QgYDnnNMYTcf8ElbxxFzX0IZo+vabQqSPAjC3c1wJrKB5E19VwQei89QCiZZP86DCPF7g==";
  };
  terminalAssets = pkgs.runCommand "terminal-assets" { } ''
    mkdir -p $out
    tar -xOzf ${xterm} package/lib/xterm.js > $out/xterm.js
    tar -xOzf ${xterm} package/css/xterm.css > $out/xterm.css
    tar -xzf ${fit} -C $out --strip-components=2 package/lib/addon-fit.js
    tar -xOzf ${xterm} package/LICENSE > $out/LICENSE.xterm
    tar -xOzf ${fit} package/LICENSE > $out/LICENSE.fit
  '';
in
{
  client = package "window-client" [ "view" ] ''
    mkdir -p $out/www/display
    cp ${display}/display.js $out/www/display/
    cp ${theme} $out/www/theme.css
    cp ${styles}/{icons.css,LICENSE.phosphor} $out/www/
    mkdir -p $out/www/lib
    cp ${scripts}/{icons,window,palette}.js $out/www/
    cp ${scripts}/lib/{listbox,menu,table,inline}.js $out/www/lib/
  '';
  terminal = package "terminal" [ "window-client" "busybox" ] ''
    ${desktop "terminal/land.low.Terminal.desktop"}
    cp -r ${server}/. $out/
    chmod u+w $out/usr/share/terminal $out/usr/bin
    cp ${styles}/LICENSE.phosphor ${terminalAssets}/LICENSE.* $out/usr/share/terminal/
    ${frontend "terminal"}
    ${document "terminal" {
      "return.css" = "${styles}/return.css";
      "xterm.css" = "${terminalAssets}/xterm.css";
      "xterm.js" = "${terminalAssets}/xterm.js";
      "addon-fit.js" = "${terminalAssets}/addon-fit.js";
      "app.js" = "app.js";
    }}
    ${pkgs.gzip}/bin/gzip -nk9 $out/usr/share/terminal/index.html
  '';
  installer = application "installer" [ "busybox" ] (
    frontend "installer"
    + ''
      ${desktop "installer/land.low.Installer.desktop"}
      ${document "installer" { "app.js" = "app.js"; }}
    ''
  );
  edit = application "edit" [ ] ''
    ${desktop "edit/land.low.Edit.desktop"}
    cp ${editor}/LICENSES $out/usr/share/edit/
    ${document "edit" {
      "source.css" = "${styles}/source.css";
      "syntax.css" = ./lib/syntax.css;
      "edit.js" = "${editor}/edit.js";
    }}
  '';
  preview = application "preview" [ "busybox" ] ''
    ${desktop "preview/land.low.Preview.desktop"}
    install -Dm755 ${./preview/launch} $out/usr/lib/preview/launch
    cp ${reader}/{reader.js,LICENSES} $out/usr/share/preview/
    install -m755 ${./preview/table} $out/usr/bin/table
    tar -xOzf ${marked} package/lib/marked.umd.js > marked.js
    tar -xOzf ${marked} package/LICENSE.md > $out/usr/share/preview/LICENSE.marked
    tar -xOzf ${dsv} package/dist/d3-dsv.min.js > dsv.js
    tar -xOzf ${dsv} package/LICENSE > $out/usr/share/preview/LICENSE.d3-dsv
    ${pkgs.esbuild}/bin/esbuild ${sources}/windows/preview/preview.ts \
      --external:./reader.js --bundle --minify --format=esm --outfile=preview.js
    ${document "preview" {
      "marked.umd.js" = "marked.js";
      "d3-dsv.min.js" = "dsv.js";
      "table.css" = "${styles}/table.css";
      "source.css" = "${styles}/source.css";
      "syntax.css" = ./lib/syntax.css;
      "icons.css" = "${styles}/icons.css";
      "preview.js" = "preview.js";
    }}
  '';
  files =
    application "files"
      [
        "busybox"
        "desktop-entries"
        "preview"
        "edit"
        "terminal"
      ]
      (
        frontend "files"
        + ''
          ${desktop "files/land.low.Files.desktop"}
          ${document "files" {
            "icons.css" = "${styles}/icons.css";
            "app.js" = "app.js";
          }}
        ''
      );
  pick = tool "pick" [ ];
  plot = tool "plot" [ ];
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
    mkdir -p $out/www/workspace
    install -Dm755 ${./workspace/workspace} $out/usr/bin/workspace
    cp ${./workspace/index.html} $out/www/workspace/index.html
    cat ${theme} ${styles}/icons.css ${./workspace/workspace.css} > $out/www/workspace/workspace.css
    cp ${scripts}/workspace/*.js $out/www/workspace/
  '';
  processes = application "processes" [ ] (
    frontend "processes"
    + ''
      ${desktop "processes/land.low.Processes.desktop"}
      ${document "processes" {
        "table.css" = "${styles}/table.css";
        "icons.css" = "${styles}/icons.css";
        "app.js" = "app.js";
      }}
    ''
  );
}
