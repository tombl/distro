/* SPDX-License-Identifier: MIT */
/* What the host must refuse: a buffer this process was not given, and a batch
 * that is not a GL stream. The kernel logs each refusal. A second context then
 * checks that the machine and other contexts still work. */
#include <EGL/egl.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include "gl.h"

GL_APICALL void GL_APIENTRY glEGLImageTargetTexture2DOES(GLenum, void *);

static int draws(EGLDisplay dpy, EGLContext context, EGLSurface surface)
{
	unsigned char pixel[4] = { 0 };
	eglMakeCurrent(dpy, surface, surface, context);
	glClearColor(0, 1, 0, 1);
	glClear(GL_COLOR_BUFFER_BIT);
	glReadPixels(0, 0, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, pixel);
	return pixel[1] == 255;
}

int main(void)
{
	/* A buffer from another open file, as another process would have. */
	int other = open("/dev/dri/renderD128", O_RDWR | O_CLOEXEC);
	uint32_t resource = 0;
	if (!gl_drm_create(other, 16, 16, 1, &resource)) return puts("no buffer"), 1;

	EGLDisplay dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
	EGLSurface surface = eglCreatePbufferSurface(dpy, 0, (EGLint[]){ EGL_WIDTH, 4, EGL_HEIGHT, 4, EGL_NONE });
	EGLContext context = eglCreateContext(dpy, 0, 0, 0);
	printf("before: draws %d\n", draws(dpy, context, surface));

	GLuint texture, framebuffer;
	glGenTextures(1, &texture);
	glBindTexture(GL_TEXTURE_2D, texture);
	glFlush();
	struct gl_image forged = { .fd = gl_current()->transport->drm_fd, .handle = 1, .resource = resource };
	glEGLImageTargetTexture2DOES(GL_TEXTURE_2D, &forged);
	glFlush();
	glGenFramebuffers(1, &framebuffer);
	glBindFramebuffer(GL_FRAMEBUFFER, framebuffer);
	glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texture, 0);
	int got = glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
	printf("forged buffer: %s\n", got ? "ACCEPTED" : "refused");
	glBindFramebuffer(GL_FRAMEBUFFER, 0);

	struct gl_transport *transport = gl_current()->transport;
	transport->submit(transport, (uint32_t[]){ 0, 0 }, 8, 0);
	transport->submit(transport, (uint32_t[]){ 1023 | 1 << 10 }, 4, 0);
	transport->submit(transport, (uint32_t[]){ 1 | 4000 << 10 }, 4, 0);
	printf("after bad batches: draws %d\n", draws(dpy, context, surface));

	EGLContext second = eglCreateContext(dpy, 0, 0, 0);
	EGLSurface target = eglCreatePbufferSurface(dpy, 0, (EGLint[]){ EGL_WIDTH, 4, EGL_HEIGHT, 4, EGL_NONE });
	printf("second context: draws %d\n", draws(dpy, second, target));
	return got;
}
