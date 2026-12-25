/* SPDX-License-Identifier: MIT */
/* reset [IGNORE]: draws until the page takes its WebGL context away, then makes
 * a new one and draws again, as a program should after a GPU reset. With IGNORE
 * it does not ask to be told, so the library must end it. */
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl3.h>
#define GL_GLEXT_PROTOTYPES
#include <GLES2/gl2ext.h>
#include <stdio.h>
#include <string.h>

static EGLDisplay dpy;
static EGLSurface surface;

static EGLContext start(EGLint strategy)
{
	EGLContext context = eglCreateContext(dpy, 0, 0, (EGLint[]){
		EGL_CONTEXT_OPENGL_RESET_NOTIFICATION_STRATEGY_EXT, strategy, EGL_NONE });
	if (context)
		eglMakeCurrent(dpy, surface, surface, context);
	return context;
}

static int draws(int color)
{
	unsigned char pixel[4] = { 0 };
	glClearColor(0, color / 255.0f, 0, 1);
	glClear(GL_COLOR_BUFFER_BIT);
	glReadnPixelsKHR(0, 0, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, sizeof(pixel), pixel);
	return pixel[1] == color && glGetError() == GL_NO_ERROR;
}

/* The other functions that come with GL_KHR_robustness. */
static int uniforms(void)
{
	const char *sources[] = {
		"uniform mat4 m; void main() { gl_Position = m[3]; }",
		"precision mediump float; uniform ivec2 i[2]; void main() { gl_FragColor = vec4(i[1], i[0]); }",
	};
	GLuint program = glCreateProgram();
	for (int i = 0; i < 2; i++) {
		GLuint shader = glCreateShader(i ? GL_FRAGMENT_SHADER : GL_VERTEX_SHADER);
		glShaderSource(shader, 1, &sources[i], NULL);
		glCompileShader(shader);
		glAttachShader(program, shader);
	}
	glLinkProgram(program);
	glUseProgram(program);
	GLfloat matrix[16], got[16] = { 0 };
	for (int i = 0; i < 16; i++)
		matrix[i] = i + 0.5f;
	GLint pair[2] = { 0 }, m = glGetUniformLocation(program, "m"), i = glGetUniformLocation(program, "i[1]");
	glUniformMatrix4fv(m, 1, GL_FALSE, matrix);
	glUniform2i(i, 7, -9);
	glGetUniformfv(program, m, got);
	glGetnUniformivKHR(program, i, sizeof(pair), pair);
	int good = !memcmp(got, matrix, sizeof(got)) && pair[0] == 7 && pair[1] == -9 && !glGetError();
	glGetnUniformfvKHR(program, m, sizeof(got) - 1, got);
	return good && glGetError() == GL_INVALID_OPERATION && glGetError() == GL_NO_ERROR;
}

int main(int argc, char **argv)
{
	(void)argv;
	setvbuf(stdout, NULL, _IONBF, 0);
	dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
	eglInitialize(dpy, NULL, NULL);
	surface = eglCreatePbufferSurface(dpy, 0, (EGLint[]){ EGL_WIDTH, 4, EGL_HEIGHT, 4, EGL_NONE });
	EGLContext old = start(argc > 1 ? EGL_NO_RESET_NOTIFICATION : EGL_LOSE_CONTEXT_ON_RESET);
	int good = draws(10) && uniforms();
	printf("before: %s\n", good ? "draws" : "DOES NOT DRAW");
	while (glGetGraphicsResetStatusKHR() == GL_NO_ERROR)
		if (!eglSwapBuffers(dpy, surface))
			break;
	printf("after: status 0x%x, error 0x%x, then 0x%x\n", glGetGraphicsResetStatusKHR(), glGetError(), glGetError());
	good &= !eglSwapBuffers(dpy, surface) && eglGetError() == EGL_CONTEXT_LOST;
	EGLContext next = start(EGL_LOSE_CONTEXT_ON_RESET);
	eglDestroyContext(dpy, old);
	good &= next && draws(20) && glGetGraphicsResetStatusKHR() == GL_NO_ERROR && eglSwapBuffers(dpy, surface);
	printf("new context: %s\n", good ? "draws" : "DOES NOT DRAW");
	return !good;
}
