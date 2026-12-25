/* SPDX-License-Identifier: MIT */
/* EGL 1.5 over the GL stream: one display, and D24S8 configs with and without
 * alpha. Drawing always has alpha; only what the config reports differs. */
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <drm-uapi/drm_fourcc.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <gbm.h>
#include "gl.h"
#include "window.h"

struct surface {
	GLuint id;
	EGLint width, height;
	EGLContext owner; /* the context that created it on the host */
	struct gl_window *window;
};

/* On GBM and Wayland a window is a gl_window. Otherwise it is NULL for the
 * default size, or Mali's fbdev_window. */
struct fbdev_window { unsigned short width, height; };

static _Thread_local EGLint error = EGL_SUCCESS;
static _Thread_local struct surface *current_surface;
static GLuint next_surface = 1;
static int swap_interval = 1;
static int display_storage, configs[2];
static enum { FBDEV, GBM, WAYLAND } platform_type;
#define DISPLAY ((EGLDisplay)&display_storage)

static EGLBoolean fail(EGLint code) { error = code; return EGL_FALSE; }

EGLint eglGetError(void) { EGLint e = error; error = EGL_SUCCESS; return e; }

EGLDisplay eglGetDisplay(EGLNativeDisplayType native)
{
	/* A wl_display and a gbm_device look alike here, and only the visual id
	 * depends on which it is. */
	platform_type = native == EGL_DEFAULT_DISPLAY ? FBDEV : GBM;
	return DISPLAY;
}

EGLDisplay eglGetPlatformDisplay(EGLenum platform, void *native, const EGLAttrib *attribs)
{
	(void)native, (void)attribs;
	platform_type = platform == EGL_PLATFORM_GBM_KHR ? GBM : platform == EGL_PLATFORM_WAYLAND_KHR ? WAYLAND : FBDEV;
	return DISPLAY;
}

static EGLDisplay get_platform_display_ext(EGLenum platform, void *native, const EGLint *attribs)
{
	(void)attribs;
	return eglGetPlatformDisplay(platform, native, NULL);
}

EGLBoolean eglInitialize(EGLDisplay dpy, EGLint *major, EGLint *minor)
{
	(void)dpy;
	if (major) *major = 1;
	if (minor) *minor = 5;
	return EGL_TRUE;
}

EGLBoolean eglTerminate(EGLDisplay dpy) { (void)dpy; return EGL_TRUE; }
EGLBoolean eglReleaseThread(void) { return EGL_TRUE; }

/* gl4es implements desktop GL in an OpenGL ES context. */
#ifdef GL4ES
#define API_BITS (EGL_OPENGL_ES2_BIT | EGL_OPENGL_ES3_BIT | EGL_OPENGL_BIT)
#else
#define API_BITS (EGL_OPENGL_ES2_BIT | EGL_OPENGL_ES3_BIT)
#endif
static _Thread_local EGLenum bound_api = EGL_OPENGL_ES_API;

EGLBoolean eglBindAPI(EGLenum api)
{
	if (api != EGL_OPENGL_ES_API && (api != EGL_OPENGL_API || !(API_BITS & EGL_OPENGL_BIT)))
		return fail(EGL_BAD_PARAMETER);
	bound_api = api;
	return EGL_TRUE;
}

EGLenum eglQueryAPI(void) { return bound_api; }


EGLBoolean eglSwapInterval(EGLDisplay dpy, EGLint interval)
{
	(void)dpy;
	swap_interval = interval;
	return EGL_TRUE;
}

const char *eglQueryString(EGLDisplay dpy, EGLint name)
{
	switch (name) {
	case EGL_VENDOR: return "Lowland";
	case EGL_VERSION: return "1.5 WebGL2 stream";
	case EGL_CLIENT_APIS: return "OpenGL_ES";
	case EGL_EXTENSIONS:
		return dpy ? "EGL_KHR_surfaceless_context EGL_KHR_image_base EGL_KHR_no_config_context "
			     "EGL_EXT_image_dma_buf_import EGL_EXT_image_dma_buf_import_modifiers EGL_KHR_fence_sync EGL_KHR_wait_sync "
			     "EGL_ANDROID_native_fence_sync EGL_EXT_create_context_robustness"
			   : "EGL_EXT_client_extensions EGL_EXT_platform_base EGL_KHR_platform_gbm "
			     "EGL_MESA_platform_gbm EGL_KHR_platform_wayland EGL_EXT_platform_wayland "
			     "EGL_MESA_platform_surfaceless";
	}
	fail(EGL_BAD_PARAMETER);
	return NULL;
}

EGLBoolean eglGetConfigAttrib(EGLDisplay dpy, EGLConfig config, EGLint attribute, EGLint *value)
{
	bool alpha = config != &configs[1];
	(void)dpy;
	switch (attribute) {
	case EGL_BUFFER_SIZE: *value = alpha ? 32 : 24; break;
	case EGL_ALPHA_SIZE: *value = alpha ? 8 : 0; break;
	case EGL_RED_SIZE: case EGL_GREEN_SIZE: case EGL_BLUE_SIZE:
	case EGL_STENCIL_SIZE: *value = 8; break;
	case EGL_DEPTH_SIZE: *value = 24; break;
	case EGL_CONFIG_ID: *value = alpha ? 1 : 2; break;
	case EGL_NATIVE_VISUAL_ID:
		*value = platform_type != GBM ? 0 : alpha ? GBM_FORMAT_ARGB8888 : GBM_FORMAT_XRGB8888;
		break;
	case EGL_CONFIG_CAVEAT: case EGL_TRANSPARENT_TYPE: *value = EGL_NONE; break;
	case EGL_COLOR_BUFFER_TYPE: *value = EGL_RGB_BUFFER; break;
	case EGL_SURFACE_TYPE: *value = EGL_WINDOW_BIT | EGL_PBUFFER_BIT; break;
	case EGL_RENDERABLE_TYPE: case EGL_CONFORMANT: *value = API_BITS; break;
	case EGL_MAX_SWAP_INTERVAL: *value = 1; break;
	case EGL_MAX_PBUFFER_WIDTH: case EGL_MAX_PBUFFER_HEIGHT: *value = 4096; break;
	case EGL_MAX_PBUFFER_PIXELS: *value = 4096 * 4096; break;
	default: *value = 0;
	}
	return EGL_TRUE;
}

static bool matches(EGLDisplay dpy, EGLConfig config, const EGLint *attribs)
{
	for (; attribs && *attribs != EGL_NONE; attribs += 2) {
		EGLint value;
		eglGetConfigAttrib(dpy, config, attribs[0], &value);
		if (attribs[1] == EGL_DONT_CARE)
			continue;
		switch (attribs[0]) {
		case EGL_SURFACE_TYPE: case EGL_RENDERABLE_TYPE: case EGL_CONFORMANT:
			if ((value & attribs[1]) != attribs[1])
				return false;
			break;
		case EGL_RED_SIZE: case EGL_GREEN_SIZE: case EGL_BLUE_SIZE: case EGL_ALPHA_SIZE:
		case EGL_BUFFER_SIZE: case EGL_DEPTH_SIZE: case EGL_STENCIL_SIZE: case EGL_SAMPLES:
		case EGL_SAMPLE_BUFFERS:
			if (value < attribs[1])
				return false;
			break;
		case EGL_CONFIG_ID:
			if (value != attribs[1])
				return false;
		}
	}
	return true;
}

EGLBoolean eglChooseConfig(EGLDisplay dpy, const EGLint *attribs, EGLConfig *out, EGLint size,
			   EGLint *count)
{
	*count = 0;
	for (int i = 0; i < 2; i++) {
		if (!matches(dpy, &configs[i], attribs))
			continue;
		if (out && *count < size)
			out[*count] = &configs[i];
		if (!out || *count < size)
			++*count;
	}
	return EGL_TRUE;
}

EGLBoolean eglGetConfigs(EGLDisplay dpy, EGLConfig *out, EGLint size, EGLint *count)
{
	return eglChooseConfig(dpy, NULL, out, size, count);
}

EGLContext eglCreateContext(EGLDisplay dpy, EGLConfig config, EGLContext share, const EGLint *attribs)
{
	bool notify_reset = false;
	(void)dpy, (void)config;
	/* The other attribute of robust contexts needs nothing: WebGL checks the
	 * bounds of every access. */
	for (; attribs && *attribs != EGL_NONE; attribs += 2)
		if (attribs[0] == EGL_CONTEXT_OPENGL_RESET_NOTIFICATION_STRATEGY_EXT ||
		    attribs[0] == EGL_CONTEXT_OPENGL_RESET_NOTIFICATION_STRATEGY)
			notify_reset = attribs[1] == EGL_LOSE_CONTEXT_ON_RESET;
	if (share) {
		fail(EGL_BAD_MATCH);
		return EGL_NO_CONTEXT;
	}
	struct gl_context *gl = gl_context_create(notify_reset);
	if (!gl)
		fail(EGL_BAD_ALLOC);
	return gl;
}

EGLBoolean eglDestroyContext(EGLDisplay dpy, EGLContext context)
{
	(void)dpy;
	if (gl_current() == context)
		gl_make_current(NULL);
	if (getenv("EGL_STATS")) {
		struct gl_context *gl = context;
		fprintf(stderr, "EGL_STATS: %llu calls, %llu synchronous, %llu bytes\n",
			(unsigned long long)gl->calls, (unsigned long long)gl->syncs,
			(unsigned long long)gl->bytes);
	}
	gl_context_destroy(context);
	return EGL_TRUE;
}

static EGLSurface create_surface(EGLint width, EGLint height)
{
	struct surface *surface = calloc(1, sizeof(*surface));
	*surface = (struct surface){ .id = next_surface++, .width = width, .height = height };
	return surface;
}

EGLSurface eglCreateWindowSurface(EGLDisplay dpy, EGLConfig config, EGLNativeWindowType window,
				  const EGLint *attribs)
{
	const struct fbdev_window *fbdev = (const void *)window;
	(void)dpy, (void)config, (void)attribs;
	if (platform_type != FBDEV) {
		struct gl_window *native = (void *)window;
		struct surface *surface = create_surface(native->width, native->height);
		surface->window = native;
		return surface;
	}
	return fbdev ? create_surface(fbdev->width, fbdev->height) : create_surface(1280, 720);
}

EGLSurface eglCreatePlatformWindowSurface(EGLDisplay dpy, EGLConfig config, void *window,
					  const EGLAttrib *attribs)
{
	(void)attribs;
	return eglCreateWindowSurface(dpy, config, (EGLNativeWindowType)window, NULL);
}

EGLSurface eglCreatePbufferSurface(EGLDisplay dpy, EGLConfig config, const EGLint *attribs)
{
	EGLint width = 1, height = 1;
	(void)dpy, (void)config;
	for (; attribs && *attribs != EGL_NONE; attribs += 2) {
		if (attribs[0] == EGL_WIDTH) width = attribs[1];
		if (attribs[0] == EGL_HEIGHT) height = attribs[1];
	}
	return create_surface(width, height);
}

EGLSurface eglCreatePixmapSurface(EGLDisplay dpy, EGLConfig config, EGLNativePixmapType pixmap,
				  const EGLint *attribs)
{
	(void)dpy, (void)config, (void)pixmap, (void)attribs;
	fail(EGL_BAD_MATCH); /* no config offers EGL_PIXMAP_BIT */
	return EGL_NO_SURFACE;
}

EGLBoolean eglDestroySurface(EGLDisplay dpy, EGLSurface handle)
{
	struct surface *surface = handle;
	(void)dpy;
	if (surface->owner && surface->owner == gl_current())
		gl_destroy_surface(surface->id);
	if (current_surface == surface)
		current_surface = NULL;
	free(surface);
	return EGL_TRUE;
}

EGLBoolean eglQuerySurface(EGLDisplay dpy, EGLSurface handle, EGLint attribute, EGLint *value)
{
	struct surface *surface = handle;
	(void)dpy;
	switch (attribute) {
	case EGL_WIDTH: *value = surface->width; break;
	case EGL_HEIGHT: *value = surface->height; break;
	case EGL_CONFIG_ID: *value = 1; break;
	default: return fail(EGL_BAD_ATTRIBUTE);
	}
	return EGL_TRUE;
}

EGLBoolean eglMakeCurrent(EGLDisplay dpy, EGLSurface draw, EGLSurface read, EGLContext context)
{
	struct surface *surface = draw;
	(void)dpy;
	if (draw != read)
		return fail(EGL_BAD_MATCH);
	if (gl_current())
		gl_flush_batch(gl_current(), 0);
	gl_make_current(context);
	current_surface = surface;
	if (!context)
		return EGL_TRUE;
	if (surface && surface->owner != context) {
		/* The other context may be gone, so its contents are lost. */
		surface->owner = context;
		gl_surface(surface->id, surface->width, surface->height);
	}
	gl_bind_surface(surface ? surface->id : 0);
	if (surface && !gl_current()->had_surface) {
		gl_current()->had_surface = true;
		glViewport(0, 0, surface->width, surface->height);
		glScissor(0, 0, surface->width, surface->height);
	}
	return EGL_TRUE;
}

EGLBoolean eglSwapBuffers(EGLDisplay dpy, EGLSurface handle)
{
	(void)dpy;
	if (!gl_current() || handle != current_surface)
		return fail(EGL_BAD_SURFACE);
	if (gl_current()->lost)
		return fail(EGL_CONTEXT_LOST);
	struct surface *surface = current_surface;
	struct gl_window *window = surface->window;
	if (!window) {
		gl_swap(gl_current(), surface->id, 0);
		return gl_current()->lost ? fail(EGL_CONTEXT_LOST) : EGL_TRUE;
	}
	int width = window->width, height = window->height;
	uint32_t resource = window->next(window, gl_current()->transport->drm_fd, swap_interval);
	if (!resource)
		return fail(EGL_BAD_ALLOC);
	gl_swap(gl_current(), surface->id, resource);
	if (window->swapped)
		window->swapped(window);
	if (surface->width != width || surface->height != height) {
		surface->width = width;
		surface->height = height;
		gl_destroy_surface(surface->id);
		gl_surface(surface->id, width, height);
		gl_bind_surface(surface->id);
	}
	return gl_current()->lost ? fail(EGL_CONTEXT_LOST) : EGL_TRUE;
}

EGLContext eglGetCurrentContext(void) { return gl_current(); }
EGLDisplay eglGetCurrentDisplay(void) { return gl_current() ? DISPLAY : EGL_NO_DISPLAY; }
EGLSurface eglGetCurrentSurface(EGLint which) { (void)which; return current_surface; }

EGLBoolean eglQueryContext(EGLDisplay dpy, EGLContext context, EGLint attribute, EGLint *value)
{
	(void)dpy, (void)context;
	*value = attribute == EGL_CONTEXT_CLIENT_VERSION ? 3 : attribute == EGL_CONFIG_ID ? 1 : 0;
	return EGL_TRUE;
}

EGLBoolean eglWaitClient(void) { glFinish(); return EGL_TRUE; }
EGLBoolean eglWaitGL(void) { return eglWaitClient(); }
EGLBoolean eglWaitNative(EGLint engine) { (void)engine; return EGL_TRUE; }

/* Images: a dma-buf that this process received, or that it creates. */

static EGLImage create_image(EGLenum target, const EGLint *attribs)
{
	int dmabuf = -1;
	for (; attribs && *attribs != EGL_NONE; attribs += 2)
		if (attribs[0] == EGL_DMA_BUF_PLANE0_FD_EXT)
			dmabuf = fcntl(attribs[1], F_DUPFD_CLOEXEC, 0);
	if (target != EGL_LINUX_DMA_BUF_EXT || dmabuf < 0) {
		fail(EGL_BAD_PARAMETER);
		return EGL_NO_IMAGE;
	}
	struct gl_image *image = malloc(sizeof(*image));
	*image = (struct gl_image){ .dmabuf = dmabuf };
	return image;
}

/* The host reads these formats' bytes only from its own buffers, so their order
 * in memory never shows. */
static const EGLint formats[] = { DRM_FORMAT_ARGB8888, DRM_FORMAT_XRGB8888, DRM_FORMAT_ABGR8888,
				  DRM_FORMAT_XBGR8888 };

static EGLBoolean query_formats(EGLDisplay dpy, EGLint size, EGLint *out, EGLint *count)
{
	(void)dpy;
	*count = sizeof(formats) / sizeof(*formats);
	if (size && size < *count)
		*count = size;
	if (size)
		memcpy(out, formats, *count * sizeof(*formats));
	return EGL_TRUE;
}

static EGLBoolean query_modifiers(EGLDisplay dpy, EGLint format, EGLint size, EGLuint64KHR *modifiers,
				  EGLBoolean *external_only, EGLint *count)
{
	(void)dpy, (void)format;
	*count = 1;
	if (size && modifiers)
		modifiers[0] = DRM_FORMAT_MOD_LINEAR;
	if (size && external_only)
		external_only[0] = EGL_FALSE;
	return EGL_TRUE;
}

static EGLImage create_image_khr(EGLDisplay dpy, EGLContext context, EGLenum target,
				 EGLClientBuffer buffer, const EGLint *attribs)
{
	(void)dpy, (void)context, (void)buffer;
	return create_image(target, attribs);
}

EGLImage eglCreateImage(EGLDisplay dpy, EGLContext context, EGLenum target, EGLClientBuffer buffer,
			const EGLAttrib *attribs)
{
	/* EGLAttrib is an EGLint here: both are 32 bits. */
	return create_image_khr(dpy, context, target, buffer, (const EGLint *)attribs);
}

EGLBoolean eglDestroyImage(EGLDisplay dpy, EGLImage handle)
{
	struct gl_image *image = handle;
	(void)dpy;
	/* Commands that name the resource must reach the host first. */
	if (gl_current())
		gl_flush_batch(gl_current(), 0);
	if (image->handle)
		gl_drm_close(image->fd, image->handle);
	close(image->dmabuf);
	free(image);
	return EGL_TRUE;
}

/* Syncs: the kernel's fence files. */

static EGLSync create_sync_khr(EGLDisplay dpy, EGLenum type, const EGLint *attribs)
{
	int fd = -1;
	(void)dpy;
	for (; attribs && *attribs != EGL_NONE; attribs += 2)
		if (attribs[0] == EGL_SYNC_NATIVE_FENCE_FD_ANDROID)
			fd = attribs[1];
	if (!gl_current() || (type != EGL_SYNC_FENCE && type != EGL_SYNC_NATIVE_FENCE_ANDROID)) {
		fail(EGL_BAD_MATCH);
		return EGL_NO_SYNC;
	}
	if (fd < 0)
		fd = gl_fence(gl_current());
	if (fd < 0) {
		fail(EGL_BAD_ALLOC);
		return EGL_NO_SYNC;
	}
	int *sync = malloc(sizeof(*sync));
	*sync = fd;
	return sync;
}

EGLSync eglCreateSync(EGLDisplay dpy, EGLenum type, const EGLAttrib *attribs)
{
	return create_sync_khr(dpy, type, (const EGLint *)attribs);
}

EGLBoolean eglDestroySync(EGLDisplay dpy, EGLSync sync)
{
	(void)dpy;
	close(*(int *)sync);
	free(sync);
	return EGL_TRUE;
}

EGLint eglClientWaitSync(EGLDisplay dpy, EGLSync sync, EGLint flags, EGLTime timeout)
{
	struct pollfd fence = { .fd = *(int *)sync, .events = POLLIN };
	(void)dpy, (void)flags;
	int ready = poll(&fence, 1, timeout / 1000000 > INT_MAX ? -1 : (int)(timeout / 1000000));
	return ready > 0 ? EGL_CONDITION_SATISFIED : ready ? (fail(EGL_BAD_PARAMETER), EGL_FALSE)
							   : EGL_TIMEOUT_EXPIRED;
}

/* The host runs every context's commands in the order they were sent. */
EGLBoolean eglWaitSync(EGLDisplay dpy, EGLSync sync, EGLint flags)
{
	return eglClientWaitSync(dpy, sync, flags, EGL_FOREVER) == EGL_CONDITION_SATISFIED;
}

EGLBoolean eglGetSyncAttrib(EGLDisplay dpy, EGLSync sync, EGLint attribute, EGLAttrib *value)
{
	if (attribute != EGL_SYNC_STATUS)
		return fail(EGL_BAD_ATTRIBUTE);
	*value = eglClientWaitSync(dpy, sync, 0, 0) == EGL_CONDITION_SATISFIED ? EGL_SIGNALED : EGL_UNSIGNALED;
	return EGL_TRUE;
}

static EGLint dup_native_fence_fd(EGLDisplay dpy, EGLSync sync)
{
	(void)dpy;
	return fcntl(*(int *)sync, F_DUPFD_CLOEXEC, 0);
}

__eglMustCastToProperFunctionPointerType eglGetProcAddress(const char *name)
{
#define PROC(f) { #f, (void *)f }
	static const struct { const char *name; void *proc; } procs[] = {
		PROC(eglGetError), PROC(eglGetDisplay), PROC(eglGetPlatformDisplay), PROC(eglInitialize),
		PROC(eglTerminate), PROC(eglReleaseThread), PROC(eglBindAPI), PROC(eglQueryAPI),
		PROC(eglSwapInterval), PROC(eglQueryString), PROC(eglGetConfigAttrib),
		PROC(eglChooseConfig), PROC(eglGetConfigs), PROC(eglCreateContext),
		PROC(eglDestroyContext), PROC(eglCreateWindowSurface),
		PROC(eglCreatePlatformWindowSurface), PROC(eglCreatePbufferSurface),
		PROC(eglDestroySurface), PROC(eglQuerySurface), PROC(eglMakeCurrent),
		PROC(eglSwapBuffers), PROC(eglGetCurrentContext), PROC(eglGetCurrentDisplay),
		PROC(eglGetCurrentSurface), PROC(eglQueryContext), PROC(eglWaitClient),
		PROC(eglWaitGL), PROC(eglWaitNative), PROC(eglGetProcAddress),
		PROC(eglCreateImage), PROC(eglDestroyImage),
		{ "eglCreateImageKHR", (void *)create_image_khr },
		{ "eglDestroyImageKHR", (void *)eglDestroyImage },
		PROC(eglCreateSync), PROC(eglDestroySync), PROC(eglClientWaitSync), PROC(eglWaitSync),
		PROC(eglGetSyncAttrib),
		{ "eglCreateSyncKHR", (void *)create_sync_khr },
		{ "eglDestroySyncKHR", (void *)eglDestroySync },
		{ "eglClientWaitSyncKHR", (void *)eglClientWaitSync },
		{ "eglWaitSyncKHR", (void *)eglWaitSync },
		{ "eglQueryDmaBufFormatsEXT", (void *)query_formats },
		{ "eglQueryDmaBufModifiersEXT", (void *)query_modifiers },
		{ "eglCreatePlatformWindowSurfaceEXT", (void *)eglCreatePlatformWindowSurface },
		{ "eglDupNativeFenceFDANDROID", (void *)dup_native_fence_fd },
		{ "eglGetPlatformDisplayEXT", (void *)get_platform_display_ext },
	};
	for (size_t i = 0; i < sizeof(procs) / sizeof(*procs); i++)
		if (!strcmp(procs[i].name, name))
			return (__eglMustCastToProperFunctionPointerType)procs[i].proc;
	return (__eglMustCastToProperFunctionPointerType)gl_proc_address(name);
}
