/* SPDX-License-Identifier: MIT */
/* libwayland-egl, and the Wayland side of eglSwapBuffers(). Buffers are
 * virtio-gpu resources that go to the compositor through linux-dmabuf. */
#include <drm-uapi/drm_fourcc.h>
#include <stdlib.h>
#include <unistd.h>
#include <string.h>
#include <wayland-client.h>
#include <wayland-egl.h>
#include "gl.h"
#include "linux-dmabuf-v1-client-protocol.h"
#include "window.h"

#define BUFFERS 4

struct buffer {
	struct wl_buffer *buffer;
	int fd, width, height;
	uint32_t handle, resource;
	bool busy;
};

struct wl_egl_window {
	struct gl_window base;
	int dx, dy, attached_width, attached_height;
	struct wl_display *display;
	struct wl_event_queue *queue;
	struct wl_surface *surface; /* wrapper whose events go to `queue` */
	struct zwp_linux_dmabuf_v1 *dmabuf;
	struct wl_callback *frame;
	struct buffer buffers[BUFFERS], *back;
	int interval;
};

static void global(void *data, struct wl_registry *registry, uint32_t name, const char *interface,
		   uint32_t version)
{
	struct wl_egl_window *window = data;
	(void)version;
	if (!strcmp(interface, zwp_linux_dmabuf_v1_interface.name))
		window->dmabuf = wl_registry_bind(registry, name, &zwp_linux_dmabuf_v1_interface, 3);
}

static void global_remove(void *data, struct wl_registry *registry, uint32_t name)
{
	(void)data, (void)registry, (void)name;
}

static void released(void *data, struct wl_buffer *buffer)
{
	(void)buffer;
	((struct buffer *)data)->busy = false;
}

static void frame_done(void *data, struct wl_callback *callback, uint32_t time)
{
	(void)time;
	((struct wl_egl_window *)data)->frame = NULL;
	wl_callback_destroy(callback);
}

static void destroy_buffer(struct buffer *buffer)
{
	if (!buffer->buffer)
		return;
	wl_buffer_destroy(buffer->buffer);
	gl_drm_close(buffer->fd, buffer->handle);
	*buffer = (struct buffer){ 0 };
}

static bool create_buffer(struct wl_egl_window *window, struct buffer *buffer, int fd)
{
	int width = window->base.width, height = window->base.height;
	*buffer = (struct buffer){ .fd = fd, .width = width, .height = height };
	buffer->handle = gl_drm_create(fd, width, height, 1, &buffer->resource);
	int dmabuf = buffer->handle ? gl_drm_export(fd, buffer->handle) : -1;
	if (dmabuf < 0)
		return false;
	struct zwp_linux_buffer_params_v1 *params = zwp_linux_dmabuf_v1_create_params(window->dmabuf);
	zwp_linux_buffer_params_v1_add(params, dmabuf, 0, 0, width * 4, 0, DRM_FORMAT_MOD_LINEAR);
	buffer->buffer = zwp_linux_buffer_params_v1_create_immed(params, width, height,
								 DRM_FORMAT_ARGB8888, 0);
	zwp_linux_buffer_params_v1_destroy(params);
	close(dmabuf);
	static const struct wl_buffer_listener listener = { released };
	wl_buffer_add_listener(buffer->buffer, &listener, buffer);
	return true;
}

static uint32_t next_buffer(struct gl_window *base, int fd, int interval)
{
	struct wl_egl_window *window = (struct wl_egl_window *)base;
	if (!window->dmabuf || fd < 0)
		return 0;
	window->interval = interval;
	while (interval && window->frame)
		if (wl_display_dispatch_queue(window->display, window->queue) < 0)
			return 0;
	for (;;) {
		wl_display_dispatch_queue_pending(window->display, window->queue);
		for (struct buffer *buffer = window->buffers; buffer < window->buffers + BUFFERS; buffer++) {
			if (buffer->busy)
				continue;
			if (buffer->width != base->width || buffer->height != base->height) {
				destroy_buffer(buffer);
				if (!create_buffer(window, buffer, fd))
					return 0;
			}
			window->back = buffer;
			return buffer->resource;
		}
		if (wl_display_dispatch_queue(window->display, window->queue) < 0)
			return 0;
	}
}

static void swapped(struct gl_window *base)
{
	static const struct wl_callback_listener listener = { frame_done };
	struct wl_egl_window *window = (struct wl_egl_window *)base;
	if (window->interval && !window->frame) {
		window->frame = wl_surface_frame(window->surface);
		wl_callback_add_listener(window->frame, &listener, window);
	}
	window->back->busy = true;
	wl_surface_attach(window->surface, window->back->buffer, window->dx, window->dy);
	window->dx = window->dy = 0;
	window->attached_width = window->back->width;
	window->attached_height = window->back->height;
	wl_surface_damage(window->surface, 0, 0, INT32_MAX, INT32_MAX);
	wl_surface_commit(window->surface);
	wl_display_flush(window->display);
}

struct wl_egl_window *wl_egl_window_create(struct wl_surface *surface, int width, int height)
{
	static const struct wl_registry_listener listener = { global, global_remove };
	if (width <= 0 || height <= 0)
		return NULL;
	struct wl_egl_window *window = calloc(1, sizeof(*window));
	window->base = (struct gl_window){ width, height, next_buffer, swapped };
	window->display = wl_proxy_get_display((struct wl_proxy *)surface);
	window->queue = wl_display_create_queue(window->display);
	window->surface = wl_proxy_create_wrapper(surface);
	wl_proxy_set_queue((struct wl_proxy *)window->surface, window->queue);
	struct wl_display *display = wl_proxy_create_wrapper(window->display);
	wl_proxy_set_queue((struct wl_proxy *)display, window->queue);
	struct wl_registry *registry = wl_display_get_registry(display);
	wl_proxy_wrapper_destroy(display);
	wl_registry_add_listener(registry, &listener, window);
	wl_display_roundtrip_queue(window->display, window->queue);
	wl_registry_destroy(registry);
	return window;
}

void wl_egl_window_destroy(struct wl_egl_window *window)
{
	for (int i = 0; i < BUFFERS; i++)
		destroy_buffer(&window->buffers[i]);
	if (window->frame)
		wl_callback_destroy(window->frame);
	if (window->dmabuf)
		zwp_linux_dmabuf_v1_destroy(window->dmabuf);
	wl_proxy_wrapper_destroy(window->surface);
	wl_event_queue_destroy(window->queue);
	free(window);
}

/* Takes effect at the next eglSwapBuffers(). */
void wl_egl_window_resize(struct wl_egl_window *window, int width, int height, int dx, int dy)
{
	if (width <= 0 || height <= 0)
		return;
	window->base.width = width;
	window->base.height = height;
	window->dx = dx;
	window->dy = dy;
}

void wl_egl_window_get_attached_size(struct wl_egl_window *window, int *width, int *height)
{
	if (width) *width = window->attached_width;
	if (height) *height = window->attached_height;
}
