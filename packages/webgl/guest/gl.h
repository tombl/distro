/* SPDX-License-Identifier: MIT */
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <GLES3/gl3.h>

#define ALIGN4(n) (((uint32_t)(n) + 3) & ~3u)
#define ALIGN8(n) (((uint32_t)(n) + 7) & ~7u)
#define MAX_ATTRIBS 16

/* Carries command batches to the host. One per context. Every reply starts with
 * two words: the call's result, and whether the host lost the context. */
#define REPLY_HEADER 8
struct gl_transport {
	/* Sends a batch. When reply_len is not zero the host answers with that
	 * many bytes, in submission order. */
	int (*submit)(struct gl_transport *, const void *cmds, uint32_t len, uint32_t reply_len);
	/* Blocks for the oldest outstanding reply. */
	int (*receive)(struct gl_transport *, void *reply, uint32_t reply_len);
	/* Sends a frame's last batch, then waits for the frame before it. Its
	 * reply is only the header. */
	int (*frame)(struct gl_transport *, const void *cmds, uint32_t len);
	/* Sends a batch and returns a file that polls readable once the host has
	 * run it. NULL when not a GPU device. */
	int (*fence)(struct gl_transport *, const void *cmds, uint32_t len);
	void (*close)(struct gl_transport *);
	int drm_fd; /* -1 when not a GPU device */
	bool lost; /* what the last reply said */
};
struct gl_transport *gl_drm_open(void);

/* Buffers that processes share. Each returns a GEM handle, or 0. Importing a
 * buffer that `fd` already has gives the same handle, so they are counted. */
uint32_t gl_drm_create(int fd, uint32_t width, uint32_t height, uint32_t format, uint32_t *resource);
uint32_t gl_drm_import(int fd, int dmabuf, uint32_t *resource);
int gl_drm_export(int fd, uint32_t handle);
void gl_drm_close(int fd, uint32_t handle);

/* What EGLImage points to. A context imports the dma-buf when it first uses the
 * image, because programs create images with no context current. */
struct gl_image {
	int dmabuf, fd;
	uint32_t handle, resource;
};

struct pixel_store {
	GLint alignment, row_length, image_height, skip_pixels, skip_rows, skip_images;
};

struct gl_attrib {
	const void *pointer;
	GLuint buffer; /* 0 when pointer is client memory */
	GLint size;
	GLenum type;
	GLsizei stride;
	GLboolean normalized, integer, enabled;
};

struct gl_vao {
	GLuint name, element_buffer;
	struct gl_attrib attribs[MAX_ATTRIBS];
	struct gl_vao *next;
};

struct gl_mapping {
	void *data;
	GLintptr offset;
	GLsizeiptr length;
	GLbitfield access;
};

struct gl_context {
	struct gl_transport *transport;
	uint8_t *batch;
	uint32_t batch_len, batch_size;
	uint8_t *reply;
	uint32_t reply_size;
	bool had_surface;
	/* The program asked to be told when its context is lost. */
	bool notify_reset;
	bool lost;

	/* State the guest must know to encode calls. The host owns the rest. */
	GLuint next_name;
	struct pixel_store pack, unpack;
	GLuint array_buffer, pack_buffer, unpack_buffer;
	struct gl_vao default_vao, *vao;
	GLuint stream_buffers[MAX_ATTRIBS + 1];
	struct gl_mapping mappings[8];
	char *strings[8];
	char *extensions[256];
	GLenum error;

	uint64_t calls, syncs, bytes; /* statistics */
};

struct gl_context *gl_current(void);
void gl_make_current(struct gl_context *);
struct gl_context *gl_context_create(bool notify_reset);
void gl_context_destroy(struct gl_context *);
void gl_flush_batch(struct gl_context *, uint32_t reply_len);
void gl_swap(struct gl_context *, GLuint surface, GLuint resource);
int gl_fence(struct gl_context *);
void gl_surface(GLuint id, GLsizei width, GLsizei height);
void gl_destroy_surface(GLuint id);
void gl_bind_surface(GLuint id);
void *gl_proc_address(const char *name);
