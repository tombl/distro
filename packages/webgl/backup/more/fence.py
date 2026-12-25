def edit(p,pairs):
    s=open(p).read()
    for a,b in pairs:
        assert s.count(a)==1,(p,s.count(a),a); s=s.replace(a,b)
    open(p,'w').write(s)
g='packages/webgl/guest/'
edit(g+'gl.h',[('''	void (*close)(struct gl_transport *);
''','''	/* Sends a batch and returns a file that polls readable once the host has
	 * run it. NULL when not a GPU device. */
	int (*fence)(struct gl_transport *, const void *cmds, uint32_t len);
	void (*close)(struct gl_transport *);
'''),('''void gl_surface(GLuint id''','''int gl_fence(struct gl_context *);
void gl_surface(GLuint id''')])
edit(g+'drm.c',[('''static void drm_close(''','''static int drm_fence(struct gl_transport *base, const void *cmds, uint32_t len)
{
	int fence;
	return execute((struct drm_transport *)base, cmds, len, 0, &fence) ? -1 : fence;
}

static void drm_close('''),('drm_frame, drm_close, fd','drm_frame, drm_fence, drm_close, fd')])
edit(g+'transport.c',[('vsock_frame, vsock_close, -1','vsock_frame, NULL, vsock_close, -1')])
edit(g+'gles.c',[('''GL_APICALL void GL_APIENTRY glEGLImageTargetTexture2DOES(''','''int gl_fence(struct gl_context *gl)
{
	if (!gl->transport->fence)
		return -1;
	int fd = gl->transport->fence(gl->transport, gl->batch, gl->batch_len);
	gl->bytes += gl->batch_len;
	gl->batch_len = 0;
	return fd;
}

GL_APICALL void GL_APIENTRY glEGLImageTargetTexture2DOES(''')])
edit(g+'egl.c',[('''__eglMustCastToProperFunctionPointerType eglGetProcAddress(const''','''/* Syncs: the kernel's fence files. */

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

__eglMustCastToProperFunctionPointerType eglGetProcAddress(const'''),
('#include <stdio.h>','#include <fcntl.h>\n#include <limits.h>\n#include <poll.h>\n#include <stdio.h>'),
('#include <string.h>\n','#include <string.h>\n#include <unistd.h>\n'),
('"EGL_EXT_image_dma_buf_import"','"EGL_EXT_image_dma_buf_import EGL_KHR_fence_sync EGL_KHR_wait_sync "\n			     "EGL_ANDROID_native_fence_sync"'),
('''		{ "eglGetPlatformDisplayEXT",''','''		PROC(eglCreateSync), PROC(eglDestroySync), PROC(eglClientWaitSync), PROC(eglWaitSync),
		PROC(eglGetSyncAttrib), PROC(eglQueryString),
		{ "eglCreateSyncKHR", (void *)create_sync_khr },
		{ "eglDestroySyncKHR", (void *)eglDestroySync },
		{ "eglClientWaitSyncKHR", (void *)eglClientWaitSync },
		{ "eglWaitSyncKHR", (void *)eglWaitSync },
		{ "eglDupNativeFenceFDANDROID", (void *)dup_native_fence_fd },
		{ "eglGetPlatformDisplayEXT",''')])
edit('packages/webgl/host/lowland-gl.js',[('"GL_OES_standard_derivatives"];','"GL_OES_standard_derivatives", "GL_OES_EGL_image"];')])
