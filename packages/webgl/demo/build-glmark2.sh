#!/bin/sh
# Builds glmark2-es2 and its data. Needs build.sh's environment and output,
# GUEST_CXX, ZLIB (a guest zlib), and GLMARK2, a checkout with glmark2.patch.
# shellcheck disable=SC2086,SC2010,SC2046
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
if [ -n "${WAYLAND:-}" ]; then
  # The same, in a window. There is no cursor theme to load, which it accepts.
  mkdir -p glmark2-wayland
  echo 'void *wl_cursor_theme_load(const char *n, int s, void *m) { return 0; }
    void wl_cursor_theme_destroy(void *t) {}
    void *wl_cursor_theme_get_cursor(void *t, const char *n) { return 0; }
    void *wl_cursor_image_get_buffer(void *i) { return 0; }' >glmark2-wayland/no-cursor.c
  $GUEST_CC -O2 -w -c glmark2-wayland/no-cursor.c -o glmark2-wayland/no-cursor.o
  $GUEST_CC -O2 -w -I"$WAYLAND/include" -c xdg-shell.c -o glmark2-wayland/xdg-shell.o
  for f in main.cpp gl-state-egl.cpp native-state-wayland.cpp; do
    $GUEST_CXX -std=c++17 $flags -I. -I"$WAYLAND/include" -I"$src" -I"$src/libmatrix" -I"$src/glad/include" \
      -I"$src/scene-ideas" -I"$src/scene-terrain" -DUSE_EXCEPTIONS -DEGL_NO_X11 -DGLMARK2_USE_WAYLAND=1 \
      -DGLMARK2_USE_EGL=1 -DGLMARK2_USE_GLESv2=1 -include glmark2/config.h -c "$src/$f" \
      -o "glmark2-wayland/$f.o"
  done
  others=$(ls glmark2/*.o | grep -v 'main.cpp\|gl-state-egl\|native-state')
  $GUEST_CXX -O2 -o glmark2-es2-wayland glmark2-wayland/*.o $others -L. -lwayland-egl -lEGL -lGLESv2 \
    -L"$WAYLAND/lib" -lwayland-client -L"$ZLIB/lib" -lz
fi
tar -C "$GLMARK2/data" -cf glmark2.tar models shaders textures
