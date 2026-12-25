#!/bin/bash
# eglgears (desktop GL 1.x) on gl4es on our GLES library
R=/home/user/workspace/repo; . $R/.amp/in/orb-backup/env.sh
S=/home/user/src/gl4es; O=/home/user/src/gl4es-build; mkdir -p $O; W=$R/packages/webgl
# GLES entry points renamed, reachable through eglGetProcAddress only
grep -o '{ "gl[A-Za-z0-9_]*"' $W/guest/procs.gen.h | tr -d '{ "' | sed 's/.*/#define & lgles_&/' > $O/rename.h
F="-O2 -w -DSTATICLIB -DNOX11 -DNOEGL -DNO_GBM -DNO_LOADER -DNO_INIT_CONSTRUCTOR -DDEFAULT_ES=2 -D_GNU_SOURCE -I$S/include"
find $S/src -name '*.c' | grep -v '/agl/\|/egl/' | while read f; do o=$O/$(echo ${f#$S/src/} | tr / -).o; [ $o -nt $f ] || echo "$GUEST_CC $F -c $f -o $o"; done | xargs -P4 -I{} sh -c '{} 2>>/tmp/gl4es.err || echo FAIL {}'
for f in gles egl transport drm; do $GUEST_CC -O2 -w -include $O/rename.h ${X:-} -I$GL_HEADERS -I$GBM_HEADERS -c $W/guest/$f.c -o $O/our-$f.o; done
M=$MESA_DEMOS/src
sed 's/EGL_OPENGL_ES2_BIT | EGL_OPENGL_ES3_BIT; break/EGL_OPENGL_ES2_BIT | EGL_OPENGL_ES3_BIT | EGL_OPENGL_BIT; break/; s/return api == EGL_OPENGL_ES_API ?/return api == EGL_OPENGL_ES_API || api == EGL_OPENGL_API ?/' $W/guest/egl.c > $O/egl.c
$GUEST_CC -O2 -w -include $O/rename.h -I$W/guest -I$GL_HEADERS -I$GBM_HEADERS -c $O/egl.c -o $O/our-egl.o
cat > $O/hook.c <<'END'
#include <EGL/egl.h>
#include <stdlib.h>
#include <unistd.h>
#include "gl4esinit.h"
static void size(int *w, int *h) { eglQuerySurface(eglGetCurrentDisplay(), eglGetCurrentSurface(EGL_DRAW), EGL_WIDTH, w); eglQuerySurface(eglGetCurrentDisplay(), eglGetCurrentSurface(EGL_DRAW), EGL_HEIGHT, h); }
static void *proc(const char *n) { return (void *)eglGetProcAddress(n); }
void start_gl4es(void) { setenv("LIBGL_ES","2",0); set_getprocaddress(proc); set_getmainfbsize(size); write(2,"a\n",2); initialize_gl4es(); write(2,"b\n",2); }
END
sed 's/^init(void)$/init(void)/; /^init(void)/,/^{/s/^{/{ extern void start_gl4es(void); start_gl4es();/' $M/egl/opengl/eglgears.c > $O/eglgears.c
C="$GUEST_CC -O2 -w -DHAVE_SINCOS=1 -D_GNU_SOURCE -DEGL_NO_X11 -I$GL_HEADERS -I$S/include -I$M/util -I$M/egl/eglut -I$M/egl/eglut/wsi"
rm -f $O/libGL.a; $GUEST_AR rcs $O/libGL.a $(ls $O/*.c.o)
$C -o $W/build/eglgears $O/eglgears.c $O/hook.c $M/egl/eglut/eglut.c $W/demo/eglut-fbdev.c $O/our-*.o $O/libGL.a -lm
