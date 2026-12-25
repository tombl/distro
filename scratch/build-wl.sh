#!/bin/sh
# Builds wl/*.c against the ported wayland into /tmp/extra/bin
cd /home/user/workspace/repo/.amp/in/orb-backup/wl && exec nix develop ../../../..#weston-simple-shm -c bash -c '
xdg=$(nix eval --raw nixpkgs#wayland-protocols)/share/wayland-protocols/stable/xdg-shell/xdg-shell.xml
[ -f "$xdg" ] || xdg=$(ls /nix/store/*wayland-protocols*/share/wayland-protocols/stable/xdg-shell/xdg-shell.xml | head -1)
T=$(mktemp -d); wayland-scanner client-header $xdg $T/xdg-shell-client-protocol.h; wayland-scanner private-code $xdg $T/x.c
chmod u+w /tmp/extra/bin; $CC -w -O2 -I$T -o /tmp/extra/bin/wlbench wlbench.c $T/x.c -lwayland-client -lm; ls -la /tmp/extra/bin'
