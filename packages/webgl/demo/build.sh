#!/bin/sh
# Builds the demo programs. Needs ../build.sh's environment, its output, and
# MESA_DEMOS, a checkout of mesa-demos, which is used unmodified.
# shellcheck disable=SC2086
set -eu
cd "$(dirname "$0")"
cc="$GUEST_CC -O2 -I$GL_HEADERS -I$GBM_HEADERS -I$MESA_DEMOS/src/util -I$MESA_DEMOS/src/egl/eglut -I$MESA_DEMOS/src/egl/eglut/wsi -DHAVE_SINCOS=1 -D_GNU_SOURCE"
libs="-L../build -lgbm -lEGL -lGLESv2 -lm"
$cc -o ../build/es2gears "$MESA_DEMOS/src/egl/opengles2/es2gears.c" "$MESA_DEMOS/src/util/matrix.c" \
  "$MESA_DEMOS/src/egl/eglut/eglut.c" eglut-fbdev.c $libs
$cc -o ../build/bench bench.c $libs
$cc -o ../build/share share.c $libs
$cc -I../guest -o ../build/isolation isolation.c $libs
$cc -I../guest -o ../build/leak leak.c $libs
$cc -o ../build/contexts contexts.c $libs
$cc -o ../build/reset reset.c $libs
$cc -o ../build/skip skip.c $libs
$cc -o ../build/upload upload.c $libs
if [ -n "${WAYLAND:-}" ]; then
  xml=$WAYLAND_PROTOCOLS/share/wayland-protocols/stable/xdg-shell/xdg-shell.xml
  wayland-scanner client-header "$xml" ../build/xdg-shell-client-protocol.h
  wayland-scanner private-code "$xml" ../build/xdg-shell.c
  $cc -I../build -I"$WAYLAND/include" -o ../build/es2gears-wayland \
    "$MESA_DEMOS/src/egl/opengles2/es2gears.c" "$MESA_DEMOS/src/util/matrix.c" \
    "$MESA_DEMOS/src/egl/eglut/eglut.c" eglut-wayland.c ../build/xdg-shell.c \
    -L../build -lwayland-egl $libs -L"$WAYLAND/lib" -lwayland-client
fi
