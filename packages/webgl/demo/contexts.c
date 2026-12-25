/* SPDX-License-Identifier: MIT */
/* contexts COUNT KILOBYTES SECONDS: makes contexts, has each upload some data
 * and draw, checks what they drew, then keeps them for a while. */
#include <EGL/egl.h>
#include <GLES3/gl3.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

static int draws(int color)
{
	unsigned char pixel[4] = { 0 };
	glClearColor(0, color / 255.0f, 0, 1);
	glClear(GL_COLOR_BUFFER_BIT);
	glReadPixels(0, 0, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, pixel);
	return pixel[1] == color;
}

int main(int argc, char **argv)
{
	int count = argc > 1 ? atoi(argv[1]) : 1, size = (argc > 2 ? atoi(argv[2]) : 0) * 1024;
	EGLDisplay dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
	eglInitialize(dpy, NULL, NULL);
	EGLContext *contexts = calloc(count, sizeof(*contexts));
	EGLSurface *surfaces = calloc(count, sizeof(*surfaces));
	void *data = calloc(1, size + 1);
	int made = 0, good = 0;
	for (; made < count; made++) {
		contexts[made] = eglCreateContext(dpy, 0, 0, 0);
		if (!contexts[made]) {
			printf("context %d: eglCreateContext failed, error 0x%x\n", made + 1, eglGetError());
			break;
		}
		surfaces[made] = eglCreatePbufferSurface(dpy, 0, (EGLint[]){ EGL_WIDTH, 4, EGL_HEIGHT, 4, EGL_NONE });
		eglMakeCurrent(dpy, surfaces[made], surfaces[made], contexts[made]);
		if (size) {
			GLuint buffer;
			glGenBuffers(1, &buffer);
			glBindBuffer(GL_ARRAY_BUFFER, buffer);
			glBufferData(GL_ARRAY_BUFFER, size, data, GL_STATIC_DRAW);
			glDeleteBuffers(1, &buffer);
		}
		good += draws(1 + made % 255);
	}
	/* Again, now that all exist. */
	for (int i = 0; i < made; i++) {
		eglMakeCurrent(dpy, surfaces[i], surfaces[i], contexts[i]);
		good += draws(1 + (made - i) % 255);
	}
	printf("%d contexts, %d of %d draws right\n", made, good, 2 * made);
	fflush(stdout);
	if (argc > 3) sleep(atoi(argv[3]));
	return good != 2 * made;
}
