#!/bin/sh
# Builds glmark2-es2 and its data. Needs build.sh's environment and output,
# GUEST_CXX, ZLIB (a guest zlib), and GLMARK2, a checkout with glmark2.patch.
set -eu
cd "$(dirname "$0")/../build"
mkdir -p glmark2
cat >glmark2/config.h <<'END'
#define GLMARK_VERSION "2023.01"
#define GLMARK2_EXECUTABLE "glmark2-es2"
#define GLMARK_DATA_PATH "/tmp/glmark2"
END
src=$GLMARK2/src
flags="-O2 -w -I$ZLIB/include -I$src/libpng -I$src/libjpeg-turbo"
list() { sed -n "/$2 = \[/,/^\]/s/.*'\(.*\)'.*/\1/p" "$1"; }
{
  for f in $(list "$src/libpng/meson.build" libpng_local_sources); do
    echo "$GUEST_CC $flags -c $src/libpng/$f -o glmark2/png-$f.o"
  done
  for f in $(list "$src/libjpeg-turbo/meson.build" libjpeg_turbo_local_sources); do
    echo "$GUEST_CC $flags -c $src/libjpeg-turbo/$f -o glmark2/jpeg-$f.o"
  done
  for f in $(list "$src/meson.build" common_sources) main.cpp gl-state-egl.cpp native-state-null.cpp \
    glad/src/egl.c glad/src/gles2.c; do
    case $f in *.c) cc=$GUEST_CC ;; *) cc="$GUEST_CXX -std=c++17" ;; esac
    echo "$cc $flags -I$src -I$src/libmatrix -I$src/glad/include -I$src/scene-ideas -I$src/scene-terrain -DUSE_EXCEPTIONS -DEGL_NO_X11 -DGLMARK2_USE_FBDEV=1 -DGLMARK2_USE_EGL=1 -DGLMARK2_USE_GLESv2=1 -include glmark2/config.h -c $src/$f -o glmark2/$(echo "$f" | tr / -).o"
  done
} | xargs -P "$(nproc)" -I{} sh -c '{}'
$GUEST_CXX -O2 -o glmark2-es2 glmark2/*.o -L. -lEGL -lGLESv2 -L"$ZLIB/lib" -lz
tar -C "$GLMARK2/data" -cf glmark2.tar models shaders textures
