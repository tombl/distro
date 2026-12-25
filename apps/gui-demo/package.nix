{
  busybox,
  cage,
  havoc,
  lib,
  lowland,
  pkgs,
  weston-simple-shm,
  wlroots,
}:

# `nix run .#gui-demo` serves a page that boots a compositor and a terminal.
let
  keymaps = pkgs.runCommand "gui-demo-keymaps" { } ''
    mkdir -p $out/share/X11
    cp -rL ${pkgs.xkeyboard_config}/share/X11/xkb $out/share/X11/xkb
  '';
  mkInitramfs = import ../../distro/build-support/vm-test/initramfs.nix { inherit lib pkgs; };
  image = mkInitramfs {
    name = "gui-demo";
    init = ./init.sh;
    contents = [
      busybox
      cage
      havoc
      keymaps
      weston-simple-shm
    ];
    files = {
      "/bin/tinywl" = "${wlroots}/bin/tinywl";
    };
  };
in
pkgs.writeShellApplication {
  name = "gui-demo";
  runtimeInputs = [ pkgs.nodejs_26 ];
  text = ''
    exec node ${./.}/server.js ${image} ${lowland}
  '';
  passthru = { inherit image; };
}
