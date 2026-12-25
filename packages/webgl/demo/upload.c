/* SPDX-License-Identifier: MIT */
/* Uploads more than one command can carry, and checks what arrived. */
#include <EGL/egl.h>
#include <GLES3/gl3.h>
#include <stdio.h>
#include <stdlib.h>

/* The largest texture, 64 MB. */
enum { SIZE = 4096, PIXELS = SIZE * SIZE };
static GLuint *source, *target;

static GLuint wrong(GLuint start, GLuint count)
{
	GLuint bad = 0;
	for (GLuint i = 0; i < count; i++)
		bad += target[i] != source[start + i];
	return bad;
}

static int report(const char *what, GLuint bad)
{
	GLenum error = glGetError();
	printf("%s: %u wrong, error 0x%x\n", what, bad, error);
	return bad || error;
}

/* Reads the bound framebuffer in strips, to compare it with the source. */
static GLuint wrong_pixels(GLuint start, GLsizei width, GLsizei height)
{
	GLuint bad = 0;
	for (GLsizei y = 0; y < height; y += 256) {
		GLsizei rows = height - y < 256 ? height - y : 256;
		glReadPixels(0, y, width, rows, GL_RGBA, GL_UNSIGNED_BYTE, target);
		bad += wrong(start + y * width, width * rows);
	}
	return bad;
}

static int buffer(void)
{
	GLuint name, count = PIXELS * 3 / 4, bad = 0;
	glGenBuffers(1, &name);
	glBindBuffer(GL_ARRAY_BUFFER, name);
	glBufferData(GL_ARRAY_BUFFER, count * 4, source, GL_STATIC_DRAW);
	/* Mapping it to write one word must keep all the others. */
	GLuint *map = glMapBufferRange(GL_ARRAY_BUFFER, 0, count * 4, GL_MAP_WRITE_BIT);
	map[count - 1] = source[count - 1] = 0x12345678;
	glUnmapBuffer(GL_ARRAY_BUFFER);
	for (GLuint i = 0; i < count; i += PIXELS / 16) {
		GLuint *part = glMapBufferRange(GL_ARRAY_BUFFER, i * 4, PIXELS / 16 * 4, GL_MAP_READ_BIT);
		for (GLuint j = 0; j < PIXELS / 16; j++)
			bad += part[j] != source[i + j];
		glUnmapBuffer(GL_ARRAY_BUFFER);
	}
	glDeleteBuffers(1, &name);
	return report("buffer", bad);
}

static int texture_2d(void)
{
	GLuint name;
	glGenTextures(1, &name);
	glBindTexture(GL_TEXTURE_2D, name);
	glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, SIZE, SIZE, 0, GL_RGBA, GL_UNSIGNED_BYTE, source);
	glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, name, 0);
	GLuint bad = wrong_pixels(0, SIZE, SIZE);
	glDeleteTextures(1, &name);
	return report("2D texture", bad);
}

static int texture_3d(const char *what, GLsizei size, GLsizei depth)
{
	GLuint name, bad = 0;
	glGenTextures(1, &name);
	glBindTexture(GL_TEXTURE_3D, name);
	glTexImage3D(GL_TEXTURE_3D, 0, GL_RGBA8, size, size, depth, 0, GL_RGBA, GL_UNSIGNED_BYTE,
		     source);
	for (GLsizei z = 0; z < depth; z++) {
		glFramebufferTextureLayer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, name, 0, z);
		bad += wrong_pixels(z * size * size, size, size);
	}
	glDeleteTextures(1, &name);
	return report(what, bad);
}

/* Not possible in WebGL, so the program must be told. */
static int compressed(void)
{
	GLuint name;
	glGenTextures(1, &name);
	glBindTexture(GL_TEXTURE_2D, name);
	glCompressedTexImage2D(GL_TEXTURE_2D, 0, GL_COMPRESSED_RGBA8_ETC2_EAC, SIZE, SIZE, 0,
			       SIZE * SIZE, source);
	glDeleteTextures(1, &name);
	GLenum error = glGetError();
	printf("compressed texture: error 0x%x\n", error);
	return error != GL_OUT_OF_MEMORY;
}

int main(void)
{
	EGLDisplay dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
	EGLSurface surface = eglCreatePbufferSurface(dpy, 0, (EGLint[]){ EGL_WIDTH, 4, EGL_HEIGHT, 4, EGL_NONE });
	eglMakeCurrent(dpy, surface, surface, eglCreateContext(dpy, 0, 0, 0));
	source = malloc(PIXELS * 4);
	target = malloc(SIZE * 256 * 4);
	if (!source || !target)
		return puts("no memory"), 1;
	for (GLuint i = 0; i < PIXELS; i++)
		source[i] = i * 0x9e3779b1;
	GLuint framebuffer;
	glGenFramebuffers(1, &framebuffer);
	glBindFramebuffer(GL_FRAMEBUFFER, framebuffer);
	int bad = buffer() | texture_2d();
	bad |= texture_3d("3D texture, large images", 1024, 8);
	bad |= texture_3d("3D texture, small images", 128, 300);
	return bad | compressed();
}
