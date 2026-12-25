/* SPDX-License-Identifier: MIT */
/* Measures the stream itself: synchronous calls, asynchronous calls, uploads
 * and readback. Checks the pixels it reads. */
#include <EGL/egl.h>
#include <GLES3/gl3.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static double now(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec + t.tv_nsec / 1e9;
}

static int compare(const void *a, const void *b)
{
	double x = *(const double *)a, y = *(const double *)b;
	return (x > y) - (x < y);
}

int main(void)
{
	EGLDisplay dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
	EGLConfig config;
	EGLint count;
	eglInitialize(dpy, 0, 0);
	eglChooseConfig(dpy, (EGLint[]){ EGL_NONE }, &config, 1, &count);
	EGLContext context = eglCreateContext(dpy, config, 0, 0);
	if (!context) return puts("no context"), 1;
	EGLSurface surface = eglCreateWindowSurface(dpy, config, 0, 0);
	eglMakeCurrent(dpy, surface, surface, context);
	printf("%s | %s | %s\n", glGetString(GL_VERSION), glGetString(GL_RENDERER),
	       glGetString(GL_SHADING_LANGUAGE_VERSION));

	enum { SYNCS = 1000, CALLS = 1000000 };
	static double times[SYNCS];
	for (int i = 0; i < SYNCS; i++) {
		double start = now();
		glGetError();
		times[i] = now() - start;
	}
	qsort(times, SYNCS, sizeof(*times), compare);
	printf("glGetError: median %.0f us, p90 %.0f us, p99 %.0f us\n", times[SYNCS / 2] * 1e6,
	       times[SYNCS * 9 / 10] * 1e6, times[SYNCS * 99 / 100] * 1e6);

	double start = now();
	for (int i = 0; i < CALLS; i++)
		glVertexAttrib4f(1, i, 0, 0, 1);
	double encoded = now();
	glFinish();
	printf("glVertexAttrib4f: %.2f M calls/s\n", CALLS / (now() - start) / 1e6);
	(void)encoded;

	static unsigned char pixels[1280 * 720 * 4], back[1280 * 720 * 4];
	for (size_t i = 0; i < sizeof(pixels); i++)
		pixels[i] = i * 7 + i / 1280;
	GLuint texture, framebuffer;
	glGenTextures(1, &texture);
	glBindTexture(GL_TEXTURE_2D, texture);
	glTexStorage2D(GL_TEXTURE_2D, 1, GL_RGBA8, 1280, 720);
	start = now();
	for (int i = 0; i < 30; i++)
		glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, 1280, 720, GL_RGBA, GL_UNSIGNED_BYTE, pixels);
	glFinish();
	printf("glTexSubImage2D 1280x720: %.2f ms\n", (now() - start) / 30 * 1e3);
	glGenFramebuffers(1, &framebuffer);
	glBindFramebuffer(GL_FRAMEBUFFER, framebuffer);
	glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texture, 0);
	start = now();
	for (int i = 0; i < 10; i++)
		glReadPixels(0, 0, 1280, 720, GL_RGBA, GL_UNSIGNED_BYTE, back);
	printf("glReadPixels 1280x720: %.2f ms, %s\n", (now() - start) / 10 * 1e3,
	       memcmp(pixels, back, sizeof(pixels)) ? "WRONG PIXELS" : "pixels match");

	/* A mapped write must keep the bytes it does not touch. */
	GLuint buffer;
	unsigned char bytes[64], *map;
	for (int i = 0; i < 64; i++) bytes[i] = i;
	glGenBuffers(1, &buffer);
	glBindBuffer(GL_ARRAY_BUFFER, buffer);
	glBufferData(GL_ARRAY_BUFFER, 64, bytes, GL_STATIC_DRAW);
	map = glMapBufferRange(GL_ARRAY_BUFFER, 16, 32, GL_MAP_WRITE_BIT);
	map[3] = 200;
	glUnmapBuffer(GL_ARRAY_BUFFER);
	map = glMapBufferRange(GL_ARRAY_BUFFER, 0, 64, GL_MAP_READ_BIT);
	int wrong = 0;
	for (int i = 0; i < 64; i++) wrong += map[i] != (i == 19 ? 200 : i);
	glUnmapBuffer(GL_ARRAY_BUFFER);
	printf("glMapBufferRange: %d wrong bytes\n", wrong);
	printf("glGetError: 0x%x\n", glGetError());
	eglDestroyContext(dpy, context);
	return 0;
}
