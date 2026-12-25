/* SPDX-License-Identifier: MIT */
#include <EGL/egl.h>
#include "gl4esinit.h"

static void *get_proc(const char *name) { return (void *)eglGetProcAddress(name); }

static void get_size(int *width, int *height)
{
	eglQuerySurface(eglGetCurrentDisplay(), eglGetCurrentSurface(EGL_DRAW), EGL_WIDTH, width);
	eglQuerySurface(eglGetCurrentDisplay(), eglGetCurrentSurface(EGL_DRAW), EGL_HEIGHT, height);
}

void start_gl4es(void)
{
	set_getprocaddress(get_proc);
	set_getmainfbsize(get_size);
	initialize_gl4es();
}
