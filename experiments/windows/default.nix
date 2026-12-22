# Multiple images, one embedder. Only the guest's session file selects the root app.
{
  distro ? builtins.getFlake (toString ../..),
  system ? builtins.currentSystem,
}:
let
  p = distro.legacyPackages.${system};
  pkgs = distro.inputs.nixpkgs.legacyPackages.${system};
  inherit (p.apps.site) display;
  bare = (import ../../apps/site/src/display/check.nix { inherit distro system; }).image;
  guest = p.apps.site.windows;
  repository = import ./packages.nix { inherit p pkgs; };
  www = pkgs.runCommand "windows-www" { } ''
    cp -r ${./guest/www} $out
    chmod u+w $out $out/cgi-bin
    ${pkgs.lib.concatMapStringsSep "\n"
      (command: ''
        install -m755 ${
          pkgs.replaceVars ../../apps/site/src/windows/launch.cgi { inherit command; }
        } $out/cgi-bin/new-${command}
      '')
      [
        "notes"
        "system"
        "processes"
      ]
    }
  '';
  image =
    name: command:
    p.mkImage {
      name = "windows-${name}";
      packages = [
        p.busybox
        p.git
        p.sqlite3
        guest.client
        guest.terminal
        guest.desktop
        guest.workspace
        guest.edit
        guest.preview
        guest.processes
        guest.files
        guest.pick
        guest.plot
        guest.open
        guest.packages
      ]
      ++ repository.installed;
      files = repository.files // {
        "/init" = {
          source = ./guest/init.sh;
          mode = "0755";
        };
        "/root/README.md" = {
          source = ./guest/README.md;
          mode = "0644";
        };
        "/root/guide" = ./guest/guide;
        "/usr/bin/notes" = {
          source = ./guest/notes;
          mode = "0755";
        };
        "/usr/bin/system" = {
          source = ./guest/system;
          mode = "0755";
        };
        "/usr/bin/tiles" = {
          source = ./guest/tiles;
          mode = "0755";
        };
        # The pager highlights unified diffs itself. Leave terminal colours alone.
        "/etc/gitconfig" = {
          source = pkgs.writeText "gitconfig" "[color]\n  pager = false\n";
          mode = "0644";
        };
        "/etc/profile" = {
          source = ./guest/profile;
          mode = "0644";
        };
        "/etc/session" = {
          source = pkgs.writeScript "session" "#!/bin/sh\nexec /usr/bin/${command}\n";
          mode = "0755";
        };
        "/www" = www;
      };
    };
in
pkgs.runCommand "lowland-window-experiment" { } ''
  mkdir -p $out/host/images $out/relay/_bridge
  cp ${./host}/* $out/host/
  cp ${display}/host.js $out/host/display-host.js
  install -Dm644 ${display}/display.js $out/host/display/display.js
  cp ${guest.client}/www/window.js $out/host/window.js
  # Use the same origin leases and response policy as the live and installed site.
  cp ${../../apps/bridge-site/client.js} $out/host/client.js
  ${pkgs.esbuild}/bin/esbuild ${../../apps/site/src/display/origins.ts} --format=esm |
    sed 's|from "@lowland/bridge-site/client"|from "./client.js"|' > $out/host/http.js
  cp ${../../apps/bridge-site/public}/_bridge/* $out/relay/_bridge/
  cp ${../../apps/bridge-site/public}/_bridge_sw.js $out/relay/
  # The package already includes the bundled worker.
  cp -r ${p.jsPackages.lowland} $out/host/lowland
  ln -s ${bare} $out/host/images/bare.erofs
  ln -s ${image "term" "terminal"} $out/host/images/term.erofs
  ln -s ${image "workspace" "workspace"} $out/host/images/workspace.erofs
  ln -s ${image "tiles" "tiles"} $out/host/images/tiles.erofs
  ln -s ${image "notes" "notes"} $out/host/images/notes.erofs
''
