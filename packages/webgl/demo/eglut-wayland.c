/* SPDX-License-Identifier: MIT */
/* A window backend for mesa-demos' eglut on Wayland, without the decorations
 * and keymap (which it maps from a file) of eglut's own. */
#include <stdlib.h>
#include <string.h>
#include <wayland-client.h>
#include <wayland-egl.h>
#include "eglutint.h"
#include "xdg-shell-client-protocol.h"

static struct wl_display *display;
static struct wl_compositor *compositor;
static struct xdg_wm_base *shell;
static struct wl_surface *surface;
static struct xdg_surface *xdg_surface;
static struct xdg_toplevel *toplevel;
static int configured, closed;

static void ping(void *data, struct xdg_wm_base *base, uint32_t serial) { xdg_wm_base_pong(base, serial); }
static const struct xdg_wm_base_listener shell_listener = { ping };

static struct wl_seat *seat;

/* A press anywhere drags the window. */
static void enter(void *data, struct wl_pointer *p, uint32_t serial, struct wl_surface *s, wl_fixed_t x, wl_fixed_t y) {}
static void leave(void *data, struct wl_pointer *p, uint32_t serial, struct wl_surface *s) {}
static void motion(void *data, struct wl_pointer *p, uint32_t time, wl_fixed_t x, wl_fixed_t y) {}
static void axis(void *data, struct wl_pointer *p, uint32_t time, uint32_t axis, wl_fixed_t value) {}
static void button(void *data, struct wl_pointer *p, uint32_t serial, uint32_t time, uint32_t button, uint32_t state)
{
	if (state == WL_POINTER_BUTTON_STATE_PRESSED)
		xdg_toplevel_move(toplevel, seat, serial);
}
static const struct wl_pointer_listener pointer_listener = { enter, leave, motion, button, axis };

static void global(void *data, struct wl_registry *registry, uint32_t name, const char *interface,
		   uint32_t version)
{
	if (!strcmp(interface, wl_compositor_interface.name))
		compositor = wl_registry_bind(registry, name, &wl_compositor_interface, 4);
	if (!strcmp(interface, wl_seat_interface.name)) {
		seat = wl_registry_bind(registry, name, &wl_seat_interface, 1);
		wl_pointer_add_listener(wl_seat_get_pointer(seat), &pointer_listener, 0);
	}
	if (!strcmp(interface, xdg_wm_base_interface.name)) {
		shell = wl_registry_bind(registry, name, &xdg_wm_base_interface, 1);
		xdg_wm_base_add_listener(shell, &shell_listener, 0);
	}
}
static void global_remove(void *data, struct wl_registry *registry, uint32_t name) {}
static const struct wl_registry_listener registry_listener = { global, global_remove };

void _eglutNativeInitDisplay(void)
{
	display = wl_display_connect(0);
	if (!display)
		_eglutFatal("failed to initialize native display");
	struct wl_registry *registry = wl_display_get_registry(display);
	wl_registry_add_listener(registry, &registry_listener, 0);
	wl_display_roundtrip(display);
	_eglut->native_dpy = display;
	_eglut->surface_type = EGL_WINDOW_BIT;
}

void _eglutNativeFiniDisplay(void) { wl_display_disconnect(display); }

static void surface_configure(void *data, struct xdg_surface *xdg, uint32_t serial)
{
	xdg_surface_ack_configure(xdg, serial);
	configured = 1;
}
static const struct xdg_surface_listener surface_listener = { surface_configure };

static void toplevel_configure(void *data, struct xdg_toplevel *toplevel, int32_t width, int32_t height,
			       struct wl_array *states)
{
	struct eglut_window *win = data;
	if (!width || !height || (width == win->native.width && height == win->native.height))
		return;
	win->native.width = width;
	win->native.height = height;
	wl_egl_window_resize((struct wl_egl_window *)win->native.u.window, width, height, 0, 0);
	if (configured && win->reshape_cb)
		win->reshape_cb(width, height);
}
static void toplevel_close(void *data, struct xdg_toplevel *toplevel) { closed = 1; }
static const struct xdg_toplevel_listener toplevel_listener = { toplevel_configure, toplevel_close };

void _eglutNativeInitWindow(struct eglut_window *win, const char *title, int x, int y, int w, int h)
{
	surface = wl_compositor_create_surface(compositor);
	win->native.width = w;
	win->native.height = h;
	win->native.u.window = (EGLNativeWindowType)wl_egl_window_create(surface, w, h);
	xdg_surface = xdg_wm_base_get_xdg_surface(shell, surface);
	xdg_surface_add_listener(xdg_surface, &surface_listener, 0);
	toplevel = xdg_surface_get_toplevel(xdg_surface);
	xdg_toplevel_add_listener(toplevel, &toplevel_listener, win);
	xdg_toplevel_set_title(toplevel, title);
	wl_surface_commit(surface);
}

void _eglutNativeFiniWindow(struct eglut_window *win)
{
	wl_egl_window_destroy((struct wl_egl_window *)win->native.u.window);
}

void _eglutNativeEventLoop(void)
{
	const char *limit = getenv("FRAMES");
	while (!configured)
		if (wl_display_dispatch(display) < 0)
			return;
	for (long frame = 0; !closed && (!limit || frame < atol(limit)); frame++) {
		struct eglut_window *win = _eglut->current;
		/* eglSwapBuffers() reads the socket; this handles our events. */
		if (wl_display_dispatch_pending(display) < 0)
			return;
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
