/* SPDX-License-Identifier: MIT */
/* Uploads and reads back part of a larger image, from memory and from a buffer. */
#include <EGL/egl.h>
#include <GLES3/gl3.h>
#include <stdio.h>
#include <string.h>

enum { SIZE = 16, X = 5, Y = 3, WIDTH = 7, HEIGHT = 9 };
static GLuint source[SIZE * SIZE], target[SIZE * SIZE];

static void part(GLenum row_length, GLenum skip_pixels, GLenum skip_rows, int on)
{
	glPixelStorei(row_length, on ? SIZE : 0);
	glPixelStorei(skip_pixels, on ? X : 0);
	glPixelStorei(skip_rows, on ? Y : 0);
}

/* Counts the part's pixels that differ, and the others that changed. */
static int wrong(void)
{
	int count = 0;
	for (int i = 0; i < SIZE * SIZE; i++) {
		int x = i % SIZE, y = i / SIZE;
		int inside = x >= X && x < X + WIDTH && y >= Y && y < Y + HEIGHT;
		count += target[i] != (inside ? source[i] : ~0u);
	}
	return count;
}

int main(void)
{
	EGLDisplay dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
	EGLSurface surface = eglCreatePbufferSurface(dpy, 0, (EGLint[]){ EGL_WIDTH, 4, EGL_HEIGHT, 4, EGL_NONE });
	eglMakeCurrent(dpy, surface, surface, eglCreateContext(dpy, 0, 0, 0));
	for (int i = 0; i < SIZE * SIZE; i++)
		source[i] = 0xff000000 | i * 0x010203;
	GLuint texture, framebuffer, buffer;
	glGenTextures(1, &texture);
	glBindTexture(GL_TEXTURE_2D, texture);
	glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, WIDTH, HEIGHT, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
	glGenFramebuffers(1, &framebuffer);
	glBindFramebuffer(GL_FRAMEBUFFER, framebuffer);
	glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texture, 0);
	int bad = 0;
	for (int from_buffer = 0; from_buffer < 2; from_buffer++) {
		if (from_buffer) {
			glGenBuffers(1, &buffer);
			glBindBuffer(GL_PIXEL_UNPACK_BUFFER, buffer);
			for (int i = 0; i < SIZE * SIZE; i++)
				source[i] ^= 0x00ffffff;
			glBufferData(GL_PIXEL_UNPACK_BUFFER, sizeof(source), source, GL_STATIC_DRAW);
		}
		part(GL_UNPACK_ROW_LENGTH, GL_UNPACK_SKIP_PIXELS, GL_UNPACK_SKIP_ROWS, 1);
		glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, WIDTH, HEIGHT, GL_RGBA, GL_UNSIGNED_BYTE,
				from_buffer ? NULL : source);
		part(GL_UNPACK_ROW_LENGTH, GL_UNPACK_SKIP_PIXELS, GL_UNPACK_SKIP_ROWS, 0);
		memset(target, 0xff, sizeof(target));
		part(GL_PACK_ROW_LENGTH, GL_PACK_SKIP_PIXELS, GL_PACK_SKIP_ROWS, 1);
		GLint skip = 0;
		glGetIntegerv(GL_PACK_SKIP_ROWS, &skip);
		glReadPixels(0, 0, WIDTH, HEIGHT, GL_RGBA, GL_UNSIGNED_BYTE, target);
		part(GL_PACK_ROW_LENGTH, GL_PACK_SKIP_PIXELS, GL_PACK_SKIP_ROWS, 0);
		int count = wrong(), error = glGetError();
		printf("from %s: %d wrong, error 0x%x\n", from_buffer ? "a buffer" : "memory", count, error);
		bad |= count || error || skip != Y;
	}
	return bad;
}
