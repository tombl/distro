/* SPDX-License-Identifier: MIT */
/* EGL 1.5 over the GL stream: one display, one RGBA8 D24S8 config. */
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "gbm-lowland.h"

struct surface {
	GLuint id;
	EGLint width, height;
	EGLContext owner; /* the context that created it on the host */
	struct gbm_surface *gbm;
};

/* On the GBM platform a window is a gbm_surface. Otherwise it is NULL for the
 * default size, or Mali's fbdev_window. */
struct fbdev_window { unsigned short width, height; };

static _Thread_local EGLint error = EGL_SUCCESS;
static _Thread_local struct surface *current_surface;
static GLuint next_surface = 1;
static int display_storage, config_storage;
static bool gbm_platform;
#define DISPLAY ((EGLDisplay)&display_storage)
#define CONFIG ((EGLConfig)&config_storage)

static EGLBoolean fail(EGLint code) { error = code; return EGL_FALSE; }

EGLint eglGetError(void) { EGLint e = error; error = EGL_SUCCESS; return e; }

EGLDisplay eglGetDisplay(EGLNativeDisplayType native)
{
	/* Only GBM has something to pass here. */
	gbm_platform = native != EGL_DEFAULT_DISPLAY;
	return DISPLAY;
}

EGLDisplay eglGetPlatformDisplay(EGLenum platform, void *native, const EGLAttrib *attribs)
{
	(void)native, (void)attribs;
	gbm_platform = platform == EGL_PLATFORM_GBM_KHR;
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
EGLBoolean eglBindAPI(EGLenum api) { return api == EGL_OPENGL_ES_API ? EGL_TRUE : fail(EGL_BAD_PARAMETER); }
EGLenum eglQueryAPI(void) { return EGL_OPENGL_ES_API; }
EGLBoolean eglSwapInterval(EGLDisplay dpy, EGLint interval) { (void)dpy, (void)interval; return EGL_TRUE; }

const char *eglQueryString(EGLDisplay dpy, EGLint name)
{
	switch (name) {
	case EGL_VENDOR: return "Lowland";
	case EGL_VERSION: return "1.5 WebGL2 stream";
	case EGL_CLIENT_APIS: return "OpenGL_ES";
	case EGL_EXTENSIONS:
		return dpy ? "EGL_KHR_surfaceless_context EGL_KHR_image_base EGL_KHR_no_config_context "
			     "EGL_EXT_image_dma_buf_import"
			   : "EGL_EXT_client_extensions EGL_EXT_platform_base EGL_KHR_platform_gbm "
			     "EGL_MESA_platform_gbm EGL_MESA_platform_surfaceless";
	}
	fail(EGL_BAD_PARAMETER);
	return NULL;
}

EGLBoolean eglGetConfigAttrib(EGLDisplay dpy, EGLConfig config, EGLint attribute, EGLint *value)
{
	(void)dpy, (void)config;
	switch (attribute) {
	case EGL_BUFFER_SIZE: *value = 32; break;
	case EGL_RED_SIZE: case EGL_GREEN_SIZE: case EGL_BLUE_SIZE: case EGL_ALPHA_SIZE:
	case EGL_STENCIL_SIZE: *value = 8; break;
	case EGL_DEPTH_SIZE: *value = 24; break;
	case EGL_CONFIG_ID: *value = 1; break;
	case EGL_NATIVE_VISUAL_ID: *value = gbm_platform ? GBM_FORMAT_ARGB8888 : 0; break;
	case EGL_CONFIG_CAVEAT: case EGL_TRANSPARENT_TYPE: *value = EGL_NONE; break;
	case EGL_COLOR_BUFFER_TYPE: *value = EGL_RGB_BUFFER; break;
	case EGL_SURFACE_TYPE: *value = EGL_WINDOW_BIT | EGL_PBUFFER_BIT; break;
	case EGL_RENDERABLE_TYPE: case EGL_CONFORMANT: *value = EGL_OPENGL_ES2_BIT | EGL_OPENGL_ES3_BIT; break;
	case EGL_MAX_SWAP_INTERVAL: *value = 1; break;
	case EGL_MAX_PBUFFER_WIDTH: case EGL_MAX_PBUFFER_HEIGHT: *value = 4096; break;
	case EGL_MAX_PBUFFER_PIXELS: *value = 4096 * 4096; break;
	default: *value = 0;
	}
	return EGL_TRUE;
}

EGLBoolean eglChooseConfig(EGLDisplay dpy, const EGLint *attribs, EGLConfig *configs, EGLint size,
			   EGLint *count)
{
	*count = 1;
	for (; attribs && *attribs != EGL_NONE; attribs += 2) {
		EGLint value;
		eglGetConfigAttrib(dpy, CONFIG, attribs[0], &value);
		if (attribs[1] == EGL_DONT_CARE)
			continue;
		if (attribs[0] == EGL_SURFACE_TYPE || attribs[0] == EGL_RENDERABLE_TYPE ||
		    attribs[0] == EGL_CONFORMANT) {
			if ((value & attribs[1]) != attribs[1])
				*count = 0;
		} else if (attribs[0] >= EGL_ALPHA_SIZE && attribs[0] <= EGL_STENCIL_SIZE) {
			if (value < attribs[1])
				*count = 0;
		} else if (attribs[0] == EGL_SAMPLES || attribs[0] == EGL_SAMPLE_BUFFERS) {
			if (attribs[1] > 0)
				*count = 0;
		}
	}
	if (configs && size && *count)
		configs[0] = CONFIG;
	return EGL_TRUE;
}

EGLBoolean eglGetConfigs(EGLDisplay dpy, EGLConfig *configs, EGLint size, EGLint *count)
{
	return eglChooseConfig(dpy, NULL, configs, size, count);
}

EGLContext eglCreateContext(EGLDisplay dpy, EGLConfig config, EGLContext share, const EGLint *attribs)
{
	(void)dpy, (void)config, (void)attribs;
	if (share) {
		fail(EGL_BAD_MATCH);
		return EGL_NO_CONTEXT;
	}
	struct gl_context *gl = gl_context_create();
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
	if (gbm_platform) {
		struct gbm_surface *gbm = (void *)window;
		struct surface *surface = create_surface(gbm->width, gbm->height);
		surface->gbm = gbm;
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
	uint32_t resource = 0;
	struct gbm_surface *gbm = current_surface->gbm;
	if (gbm && !(resource = gbm->next(gbm, gl_current()->transport->drm_fd)))
		return fail(EGL_BAD_ALLOC);
	gl_swap(gl_current(), current_surface->id, resource);
	return EGL_TRUE;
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
	struct gl_context *gl = gl_current();
	int dmabuf = -1;
	for (; attribs && *attribs != EGL_NONE; attribs += 2)
		if (attribs[0] == EGL_DMA_BUF_PLANE0_FD_EXT)
			dmabuf = attribs[1];
	int fd = gl ? gl->transport->drm_fd : -1;
	uint32_t resource, handle = 0;
	if (target == EGL_LINUX_DMA_BUF_EXT && dmabuf >= 0 && fd >= 0)
		handle = gl_drm_import(fd, dmabuf, &resource);
	if (!handle) {
		fail(EGL_BAD_PARAMETER);
		return EGL_NO_IMAGE;
	}
	struct gl_image *image = malloc(sizeof(*image));
	*image = (struct gl_image){ fd, handle, resource };
	return image;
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
	gl_drm_close(image->fd, image->handle);
	free(image);
	return EGL_TRUE;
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
		{ "eglGetPlatformDisplayEXT", (void *)get_platform_display_ext },
	};
	for (size_t i = 0; i < sizeof(procs) / sizeof(*procs); i++)
		if (!strcmp(procs[i].name, name))
			return (__eglMustCastToProperFunctionPointerType)procs[i].proc;
	return (__eglMustCastToProperFunctionPointerType)gl_proc_address(name);
}
