/* SPDX-License-Identifier: MIT */
/* A program must not reach another's data through the host. Another process
 * sends SECRET to the host. This one then sends commands whose data offsets
 * point outside the command, and looks for SECRET in what the host stored. */
#include <EGL/egl.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include "gl.h"

#define SECRET 0x5ec2e75e
#define SIZE (4 << 20)

extern char **environ;

static int run(char *self, char *mode)
{
	pid_t pid;
	int status;
	if (posix_spawn(&pid, self, NULL, NULL, (char *[]){ self, mode, NULL }, environ) ||
	    waitpid(pid, &status, 0) != pid)
		return -1;
	return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

/* The opcode of glBufferData, from a command that a real call encodes. */
static uint32_t buffer_data_opcode(void)
{
	struct gl_context *gl = gl_current();
	gl_flush_batch(gl, 0);
	glBufferData(GL_ARRAY_BUFFER, 4, "abc", GL_STATIC_DRAW);
	return *(uint32_t *)gl->batch & 1023;
}

/* How many words of the secret a buffer upload from `offset` brings in. */
static int found(uint32_t code, int32_t offset, uint32_t size)
{
	struct gl_context *gl = gl_current();
	uint32_t command[] = { code | 5 << 10, GL_ARRAY_BUFFER, size, offset, GL_STATIC_DRAW };
	gl_flush_batch(gl, 0);
	gl->transport->submit(gl->transport, command, sizeof(command), 0);
	int count = 0;
	uint32_t *data = glMapBufferRange(GL_ARRAY_BUFFER, 0, size, GL_MAP_READ_BIT);
	for (uint32_t i = 0; data && i < size / 4; i++)
		count += data[i] == SECRET;
	glUnmapBuffer(GL_ARRAY_BUFFER);
	while (glGetError());
	return count;
}

int main(int argc, char **argv)
{
	EGLDisplay dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
	eglInitialize(dpy, NULL, NULL);
	EGLSurface surface = eglCreatePbufferSurface(dpy, 0, (EGLint[]){ EGL_WIDTH, 4, EGL_HEIGHT, 4, EGL_NONE });
	eglMakeCurrent(dpy, surface, surface, eglCreateContext(dpy, 0, 0, 0));
	GLuint buffer;
	glGenBuffers(1, &buffer);
	glBindBuffer(GL_ARRAY_BUFFER, buffer);
	if (argc > 1 && !strcmp(argv[1], "victim")) {
		uint32_t *secret = malloc(SIZE);
		for (int i = 0; i < SIZE / 4; i++) secret[i] = SECRET;
		glBufferData(GL_ARRAY_BUFFER, SIZE, secret, GL_STATIC_DRAW);
		glFinish();
		return glGetError() != 0;
	}
	uint32_t code = buffer_data_opcode();
	if (run(argv[0], "victim")) return puts("the other program failed"), 1;
	int leaked = 0;
	for (int i = 0; i < 6; i++) leaked += found(code, 64 + i * (1 << 20), 1 << 20);
	leaked += found(code, -(1 << 20), 1 << 20);
	printf("another program's data: %d words leaked\n", leaked);
	return leaked != 0;
}
