/* SPDX-License-Identifier: MIT */
/* A window backend for mesa-demos' eglut: one full-screen window, no input. */
#include <stdlib.h>
#include "eglutint.h"

static struct { unsigned short width, height; } window;

void _eglutNativeInitDisplay(void)
{
	_eglut->native_dpy = EGL_DEFAULT_DISPLAY;
	_eglut->surface_type = EGL_WINDOW_BIT;
}

void _eglutNativeFiniDisplay(void) {}

void _eglutNativeInitWindow(struct eglut_window *win, const char *title, int x, int y, int w, int h)
{
	const char *width = getenv("WIDTH"), *height = getenv("HEIGHT");
	window.width = win->native.width = width ? atoi(width) : w;
	window.height = win->native.height = height ? atoi(height) : h;
	win->native.u.window = (EGLNativeWindowType)&window;
}

void _eglutNativeFiniWindow(struct eglut_window *win) {}

void _eglutNativeEventLoop(void)
{
	const char *limit = getenv("FRAMES");
	for (long frame = 0; !limit || frame < atol(limit); frame++) {
		struct eglut_window *win = _eglut->current;
		if (_eglut->idle_cb)
			_eglut->idle_cb();
		win->display_cb();
		eglSwapBuffers(_eglut->dpy, win->surface);
	}
	eglutDestroyWindow(_eglut->current->index);
}

struct eglut_wsi_interface _eglutGetWindowSystemInterface(void)
{
	return (struct eglut_wsi_interface){ 0 };
}
