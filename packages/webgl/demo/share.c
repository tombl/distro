/* SPDX-License-Identifier: MIT */
/* A small compositor's shape: client processes each draw into a GBM buffer and
 * pass it as a dma-buf over a Unix socket; the parent samples the buffers
 * through EGLImage. No pixels pass through the guest. Every process sets its GL
 * state once, so this also checks that contexts do not disturb each other.
 *
 *   share [CLIENTS [FRAMES]] */
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl3.h>
#include <GLES2/gl2ext.h>
#include <fcntl.h>
#include <gbm.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define SIZE 256
#define MAX_CLIENTS 16

extern char **environ;

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #x); exit(1); } } while (0)

static double now(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec + t.tv_nsec / 1e9;
}

static struct gbm_device *gbm;
static EGLDisplay dpy;
static PFNEGLCREATEIMAGEKHRPROC create_image;
static PFNGLEGLIMAGETARGETTEXTURE2DOESPROC image_texture;

static void start(int window)
{
	EGLConfig config;
	EGLint count;
	gbm = gbm_create_device(open("/dev/dri/renderD128", O_RDWR | O_CLOEXEC));
	dpy = eglGetPlatformDisplay(EGL_PLATFORM_GBM_KHR, gbm, 0);
	eglInitialize(dpy, 0, 0);
	eglChooseConfig(dpy, (EGLint[]){ EGL_NONE }, &config, 1, &count);
	EGLContext context = eglCreateContext(dpy, config, 0, 0);
	CHECK(context);
	EGLSurface surface = window
		? eglCreatePbufferSurface(dpy, config, (EGLint[]){ EGL_WIDTH, SIZE, EGL_HEIGHT, SIZE, EGL_NONE })
		: EGL_NO_SURFACE;
	CHECK(eglMakeCurrent(dpy, surface, surface, context));
	create_image = (void *)eglGetProcAddress("eglCreateImageKHR");
	image_texture = (void *)eglGetProcAddress("glEGLImageTargetTexture2DOES");
}

static GLuint texture_from(int dmabuf)
{
	EGLImage image = create_image(dpy, EGL_NO_CONTEXT, EGL_LINUX_DMA_BUF_EXT, 0, (EGLint[]){
		EGL_WIDTH, SIZE, EGL_HEIGHT, SIZE, EGL_LINUX_DRM_FOURCC_EXT, GBM_FORMAT_ARGB8888,
		EGL_DMA_BUF_PLANE0_FD_EXT, dmabuf, EGL_DMA_BUF_PLANE0_OFFSET_EXT, 0,
		EGL_DMA_BUF_PLANE0_PITCH_EXT, SIZE * 4, EGL_NONE });
	CHECK(image);
	GLuint texture;
	glGenTextures(1, &texture);
	glBindTexture(GL_TEXTURE_2D, texture);
	image_texture(GL_TEXTURE_2D, image);
	eglDestroyImage(dpy, image);
	return texture;
}

static GLuint program(const char *vertex, const char *fragment)
{
	const char *sources[2] = { vertex, fragment };
	GLuint p = glCreateProgram();
	for (int i = 0; i < 2; i++) {
		GLuint shader = glCreateShader(i ? GL_FRAGMENT_SHADER : GL_VERTEX_SHADER);
		glShaderSource(shader, 1, &sources[i], 0);
		glCompileShader(shader);
		glAttachShader(p, shader);
	}
	glBindAttribLocation(p, 0, "position");
	glLinkProgram(p);
	GLint linked;
	glGetProgramiv(p, GL_LINK_STATUS, &linked);
	CHECK(linked);
	glUseProgram(p);
	return p;
}

/* Clears to (index * 16, 0, 64) with a bright square, 32 pixels wide, that
 * starts at column `frame % 224` of the top row. */
static int client(int index, int frames)
{
	start(0);
	struct gbm_bo *bo = gbm_bo_create(gbm, SIZE, SIZE, GBM_FORMAT_ARGB8888, GBM_BO_USE_RENDERING);
	CHECK(bo);
	int dmabuf = gbm_bo_get_fd(bo);
	CHECK(dmabuf >= 0);
	GLuint framebuffer, buffer;
	glGenFramebuffers(1, &framebuffer);
	glBindFramebuffer(GL_FRAMEBUFFER, framebuffer);
	glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texture_from(dmabuf), 0);
	CHECK(glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE);
	GLuint p = program("attribute vec2 position; uniform float x;"
			   "void main() { gl_Position = vec4(position + vec2(x, 0.0), 0.0, 1.0); }",
			   "precision mediump float; uniform vec4 color; void main() { gl_FragColor = color; }");
	GLint x = glGetUniformLocation(p, "x");
	glUniform4f(glGetUniformLocation(p, "color"), 1, 1, index / 16.0, 1);
	static const GLfloat square[] = { -1, -1, -.75, -1, -1, -.75, -.75, -.75 };
	glGenBuffers(1, &buffer);
	glBindBuffer(GL_ARRAY_BUFFER, buffer);
	glBufferData(GL_ARRAY_BUFFER, sizeof(square), square, GL_STATIC_DRAW);
	glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, 0);
	glEnableVertexAttribArray(0);
	glViewport(0, 0, SIZE, SIZE);
	glClearColor(index * 16 / 255.0, 0, 64 / 255.0, 1);

	union { struct cmsghdr header; char data[CMSG_SPACE(sizeof(int))]; } control = { 0 };
	struct msghdr message = { .msg_iov = &(struct iovec){ "b", 1 }, .msg_iovlen = 1,
				  .msg_control = &control, .msg_controllen = sizeof(control) };
	control.header = (struct cmsghdr){ .cmsg_len = CMSG_LEN(sizeof(int)), .cmsg_level = SOL_SOCKET,
					   .cmsg_type = SCM_RIGHTS };
	memcpy(CMSG_DATA(&control.header), &dmabuf, sizeof(int));
	CHECK(sendmsg(3, &message, 0) == 1);
	for (int frame = 0; frame < frames; frame++) {
		char byte;
		glClear(GL_COLOR_BUFFER_BIT);
		glUniform1f(x, frame % 224 / 128.0);
		glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
		glFlush();
		CHECK(write(3, "f", 1) == 1);
		CHECK(read(3, &byte, 1) == 1);
	}
	CHECK(glGetError() == GL_NO_ERROR);
	return 0;
}

int main(int argc, char **argv)
{
	int clients = argc > 1 ? atoi(argv[1]) : 2, frames = argc > 2 ? atoi(argv[2]) : 500;
	if (argc > 3)
		return client(atoi(argv[3]), frames);
	CHECK(clients <= MAX_CLIENTS);
	int sockets[MAX_CLIENTS];
	pid_t pids[MAX_CLIENTS];
	GLuint textures[MAX_CLIENTS], buffer;
	start(1);
	for (int i = 0; i < clients; i++) {
		int pair[2];
		char index[8];
		CHECK(!socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair));
		sprintf(index, "%d", i + 1);
		posix_spawn_file_actions_t actions;
		posix_spawn_file_actions_init(&actions);
		posix_spawn_file_actions_adddup2(&actions, pair[1], 3);
		char count[16];
		sprintf(count, "%d", frames);
		CHECK(!posix_spawn(&pids[i], argv[0], &actions, 0,
				   (char *[]){ argv[0], "client", count, index, 0 }, environ));
		close(pair[1]);
		sockets[i] = pair[0];

		char byte;
		union { struct cmsghdr header; char data[CMSG_SPACE(sizeof(int))]; } control;
		struct msghdr message = { .msg_iov = &(struct iovec){ &byte, 1 }, .msg_iovlen = 1,
					  .msg_control = &control, .msg_controllen = sizeof(control) };
		CHECK(recvmsg(sockets[i], &message, MSG_CMSG_CLOEXEC) == 1);
		CHECK(message.msg_controllen);
		int dmabuf;
		memcpy(&dmabuf, CMSG_DATA(&control.header), sizeof(int));
		textures[i] = texture_from(dmabuf);
		close(dmabuf);
	}
	program("attribute vec2 position; varying vec2 at;"
		"void main() { at = position * 0.5 + 0.5; gl_Position = vec4(position, 0.0, 1.0); }",
		"precision mediump float; uniform sampler2D image; varying vec2 at;"
		"void main() { gl_FragColor = texture2D(image, at); }");
	static const GLfloat whole[] = { -1, -1, 1, -1, -1, 1, 1, 1 };
	glGenBuffers(1, &buffer);
	glBindBuffer(GL_ARRAY_BUFFER, buffer);
	glBufferData(GL_ARRAY_BUFFER, sizeof(whole), whole, GL_STATIC_DRAW);
	glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, 0);
	glEnableVertexAttribArray(0);

	int wrong = 0, checked = 0;
	double begin = now();
	for (int frame = 0; frame < frames; frame++) {
		for (int i = 0; i < clients; i++) {
			char byte;
			CHECK(read(sockets[i], &byte, 1) == 1);
			glBindTexture(GL_TEXTURE_2D, textures[i]);
			glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
			if (frame < 50 || frame == frames - 1) {
				unsigned char at[2][4], *p = at[0], *q = at[1];
				glReadPixels(frame % 224 + 16, 16, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, p);
				glReadPixels(128, 200, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, q);
				checked += 2;
				int bad = !(p[0] == 255 && p[1] == 255 && abs(p[2] - (i + 1) * 16) <= 1) +
					  !(q[0] == (i + 1) * 16 && q[1] == 0 && q[2] == 64);
				if (bad && !wrong)
					printf("client %d frame %d: %d,%d,%d and %d,%d,%d\n", i + 1, frame,
					       p[0], p[1], p[2], q[0], q[1], q[2]);
				wrong += bad;
				if (frame == 49 && i == clients - 1) {
					glFinish();
					begin = now();
				}
			}
			glFlush();
			CHECK(write(sockets[i], "r", 1) == 1);
		}
	}
	glFinish();
	double seconds = now() - begin;
	int failed = 0, status;
	for (int i = 0; i < clients; i++) {
		waitpid(pids[i], &status, 0);
		if (status)
			printf("client %d: status 0x%x\n", i + 1, status);
		failed += status != 0;
	}
	printf("%d clients: %d of %d pixels wrong, %d clients failed, %.0f frames/s, %.0f client buffers/s\n",
	       clients, wrong, checked, failed, (frames - 50) / seconds, (frames - 50) * clients / seconds);
	printf("glGetError: 0x%x\n", glGetError());
	return wrong || failed;
}
