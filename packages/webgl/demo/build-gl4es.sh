#!/bin/sh
# Builds eglgears, a fixed-function desktop GL program from mesa-demos, on
# gl4es. Needs build.sh's environment, GL4ES (a checkout) and MESA_DEMOS.
# shellcheck disable=SC2086
set -eu
cd "$(dirname "$0")"
out=../build/gl4es
mkdir -p $out
# Both libraries define glClear() and the rest, so ours get another name here.
# gl4es finds them with eglGetProcAddress().
sed -n 's/^{ "\(gl[A-Za-z0-9_]*\)".*/#define \1 lgles_\1/p' ../guest/procs.gen.h >$out/rename.h
for file in gles egl transport drm; do
  $GUEST_CC -O2 -w -include $out/rename.h -DGL4ES -I"$GL_HEADERS" -I"$GBM_HEADERS" -c ../guest/$file.c -o $out/$file.o
done
flags="-O2 -w -D_GNU_SOURCE -DSTATICLIB -DNOX11 -DNOEGL -DNO_GBM -DNO_LOADER -DNO_INIT_CONSTRUCTOR -DDEFAULT_ES=2"
find "$GL4ES/src" -name '*.c' ! -path '*/agl/*' ! -path '*/egl/*' | while read -r file; do
  echo "$GUEST_CC $flags -I$GL4ES/include -c $file -o $out/gl4es-$(echo "${file#"$GL4ES"/src/}" | tr / -).o"
done | xargs -P "$(nproc)" -I{} sh -c '{}'
rm -f ../build/libGL.a
"$GUEST_AR" rcs ../build/libGL.a $out/gl4es-*.o
# gl4es looks at the current context, so it starts just before eglgears' init().
sed '/^init(void)/,/^{/s/^{/{ extern void start_gl4es(void); start_gl4es();/' \
  "$MESA_DEMOS/src/egl/opengl/eglgears.c" >$out/eglgears.c
demos=$MESA_DEMOS/src
$GUEST_CC -O2 -w -DHAVE_SINCOS=1 -D_GNU_SOURCE -DEGL_NO_X11 -I"$GL_HEADERS" -I"$GL4ES/include" \
  -I"$demos/util" -I"$demos/egl/eglut" -I"$demos/egl/eglut/wsi" -o ../build/eglgears \
  $out/eglgears.c start-gl4es.c "$demos/egl/eglut/eglut.c" eglut-fbdev.c \
  $out/gles.o $out/egl.o $out/transport.o $out/drm.o ../build/libGL.a -lm
