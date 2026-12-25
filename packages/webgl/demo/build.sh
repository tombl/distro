#!/bin/sh
# Builds the demo programs. Needs ../build.sh's environment, its output, and
# MESA_DEMOS, a checkout of mesa-demos, which is used unmodified.
set -eu
cd "$(dirname "$0")"
cc="$GUEST_CC -O2 -I$GL_HEADERS -I$GBM_HEADERS -I$MESA_DEMOS/src/util -I$MESA_DEMOS/src/egl/eglut -I$MESA_DEMOS/src/egl/eglut/wsi -DHAVE_SINCOS=1 -D_GNU_SOURCE"
libs="-L../build -lgbm -lEGL -lGLESv2 -lm"
$cc -o ../build/es2gears "$MESA_DEMOS/src/egl/opengles2/es2gears.c" "$MESA_DEMOS/src/util/matrix.c" \
  "$MESA_DEMOS/src/egl/eglut/eglut.c" eglut-fbdev.c $libs
$cc -o ../build/bench bench.c $libs
$cc -o ../build/share share.c $libs
$cc -I../guest -o ../build/isolation isolation.c $libs
