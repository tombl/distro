#!/bin/sh
# Packs a compositor and its clients for the page's unpack().
#   TINYWL     tinywl, linked with wlroots' GLES2 renderer
#   SIMPLE_SHM weston-simple-shm
#   GLMARK2    its checkout, for its data
#   XKB        xkeyboard-config's share/X11/xkb
set -eu
cd "$(dirname "$0")/../build"
rm -rf wayland && mkdir -p wayland/bin
cp "$TINYWL" "$SIMPLE_SHM" es2gears-wayland glmark2-es2-wayland wayland/bin
tar -C "$GLMARK2/data" -cf - models shaders textures | (mkdir -p wayland/glmark2 && tar -C wayland/glmark2 -xf -)
cp -rL "$XKB" wayland/xkb
chmod -R u+w wayland
tar -C wayland -cf wayland.tar .
