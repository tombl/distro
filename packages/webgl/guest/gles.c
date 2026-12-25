/* SPDX-License-Identifier: MIT */
/* OpenGL ES 3.0 by sending calls to the host. encode.gen.h has every call that
 * only needs encoding; this file has the rest: memory the host cannot see
 * (client arrays, mapped buffers) and answers worth keeping in the guest. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "gl.h"
#define GL_GLEXT_PROTOTYPES
#include <GLES2/gl2ext.h>

#define BATCH_SIZE (256 * 1024)
#define MAX_COMMAND (16 * 1024 * 1024 - 4)
/* Larger uploads take several commands, so that none needs much contiguous
 * memory in the kernel. Smaller pieces make uploads slower in Firefox. */
#define MAX_UPLOAD (1024 * 1024)
/* The host has room for a reply of twice this size. */
#define MAX_READ (16 * 1024 * 1024)
#define MIN(a, b) ((a) < (b) ? (a) : (b))
#define MAX(a, b) ((a) > (b) ? (a) : (b))

static _Thread_local struct gl_context *current;

struct gl_context *gl_current(void) { return current; }
void gl_make_current(struct gl_context *gl) { current = gl; }

static void gl_error(GLenum error)
{
	if (!current->error)
		current->error = error;
}

static void *reserve(uint8_t **buffer, uint32_t *size, uint32_t need)
{
	if (need > *size) {
		uint8_t *grown = realloc(*buffer, need);
		if (!grown)
			abort();
		*buffer = grown;
		*size = need;
	}
	return *buffer;
}

/* A lost context ignores every call, for good. Like Mesa, this ends programs
 * that did not ask to be told: they would only seem to hang. */
static void check_lost(struct gl_context *gl)
{
	if (gl->lost || !gl->transport->lost)
		return;
	gl->lost = true;
	gl->error = GL_CONTEXT_LOST_KHR;
	if (gl->notify_reset)
		return;
	fputs("OpenGL: the GPU was reset, and this program cannot recover from that\n", stderr);
	abort();
}

static void receive(struct gl_context *gl, uint32_t reply_len)
{
	reserve(&gl->reply, &gl->reply_size, reply_len);
	if (gl->transport->receive(gl->transport, gl->reply, reply_len))
		abort();
	check_lost(gl);
}

void gl_flush_batch(struct gl_context *gl, uint32_t reply_len)
{
	if (!gl->batch_len && !reply_len)
		return;
	if (gl->transport->submit(gl->transport, gl->batch, gl->batch_len, reply_len))
		abort();
	gl->bytes += gl->batch_len;
	gl->batch_len = 0;
}

static uint32_t *gl_command(uint32_t opcode, uint32_t size)
{
	struct gl_context *gl = current;
	if (size > MAX_COMMAND)
		abort();
	if (gl->batch_len + size > BATCH_SIZE)
		gl_flush_batch(gl, 0);
	reserve(&gl->batch, &gl->batch_size, size > BATCH_SIZE ? size : BATCH_SIZE);
	uint32_t *cmd = (uint32_t *)(gl->batch + gl->batch_len);
	cmd[0] = opcode | (size / 4) << 10;
	gl->batch_len += size;
	gl->calls++;
	return cmd;
}

static uint32_t gl_data(uint32_t *cmd, uint32_t *at, const void *data, uint32_t size)
{
	if (!data)
		return 0;
	uint32_t offset = *at;
	memcpy((uint8_t *)cmd + offset, data, size);
	*at += ALIGN4(size);
	return offset;
}

/* Runs the batch and returns its reply, valid until the next call. */
static const uint8_t *gl_sync(uint32_t reply_len)
{
	struct gl_context *gl = current;
	gl_flush_batch(gl, reply_len);
	receive(gl, reply_len);
	gl->syncs++;
	return gl->reply;
}

static uint32_t float_bits(float f)
{
	uint32_t bits;
	memcpy(&bits, &f, 4);
	return bits;
}

/* Names come from the guest, so creating an object never waits for the host. */
static void gl_new_names(GLsizei n, GLuint *names)
{
	for (GLsizei i = 0; i < n; i++)
		names[i] = current->next_name++;
}

static uint32_t get_count(GLenum pname)
{
	switch (pname) {
	case GL_VIEWPORT: case GL_SCISSOR_BOX: case GL_COLOR_CLEAR_VALUE:
	case GL_BLEND_COLOR: case GL_COLOR_WRITEMASK:
		return 4;
	case GL_MAX_VIEWPORT_DIMS: case GL_DEPTH_RANGE:
	case GL_ALIASED_LINE_WIDTH_RANGE: case GL_ALIASED_POINT_SIZE_RANGE:
		return 2;
	case GL_COMPRESSED_TEXTURE_FORMATS: case GL_SHADER_BINARY_FORMATS:
	case GL_PROGRAM_BINARY_FORMATS:
		return 0;
	default:
		return 1;
	}
}

static uint32_t clear_count(GLenum buffer) { return buffer == GL_COLOR ? 4 : 1; }

static uint32_t block_count(GLuint program, GLuint block, GLenum pname)
{
	GLint count = 1;
	if (pname == GL_UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES)
		glGetActiveUniformBlockiv(program, block, GL_UNIFORM_BLOCK_ACTIVE_UNIFORMS, &count);
	return count;
}

static uint32_t type_size(GLenum type)
{
	switch (type) {
	case GL_BYTE: case GL_UNSIGNED_BYTE:
		return 1;
	case GL_SHORT: case GL_UNSIGNED_SHORT: case GL_HALF_FLOAT: case GL_HALF_FLOAT_OES:
		return 2;
	default:
		return 4;
	}
}

static uint32_t pixel_size(GLenum format, GLenum type)
{
	uint32_t channels = 4;
	switch (type) {
	case GL_UNSIGNED_SHORT_5_6_5: case GL_UNSIGNED_SHORT_4_4_4_4:
	case GL_UNSIGNED_SHORT_5_5_5_1:
		return 2;
	case GL_UNSIGNED_INT_2_10_10_10_REV: case GL_UNSIGNED_INT_10F_11F_11F_REV:
	case GL_UNSIGNED_INT_5_9_9_9_REV: case GL_UNSIGNED_INT_24_8:
		return 4;
	case GL_FLOAT_32_UNSIGNED_INT_24_8_REV:
		return 8;
	}
	switch (format) {
	case GL_RED: case GL_RED_INTEGER: case GL_ALPHA: case GL_LUMINANCE: case GL_DEPTH_COMPONENT:
		channels = 1;
		break;
	case GL_RG: case GL_RG_INTEGER: case GL_LUMINANCE_ALPHA:
		channels = 2;
		break;
	case GL_RGB: case GL_RGB_INTEGER:
		channels = 3;
		break;
	}
	return channels * type_size(type);
}

static uint32_t image_stride(GLsizei width, uint32_t pixel, const struct pixel_store *store)
{
	uint32_t columns = store->row_length ? store->row_length : width;
	return (columns * pixel + store->alignment - 1) & -store->alignment;
}

/* From the image's first pixel to its last. */
static uint32_t image_size(GLsizei width, GLsizei height, GLsizei depth, GLenum format,
			   GLenum type, const struct pixel_store *store)
{
	uint32_t pixel = pixel_size(format, type), stride = image_stride(width, pixel, store);
	uint32_t rows = store->image_height ? store->image_height : height;
	if (width <= 0 || height <= 0 || depth <= 0)
		return 0;
	return (depth - 1) * rows * stride + (height - 1) * stride + width * pixel;
}

/* How far the image's first pixel is from the program's pointer. */
static uint32_t image_skip(GLsizei width, GLsizei height, GLenum format, GLenum type,
			   const struct pixel_store *store, bool images)
{
	uint32_t pixel = pixel_size(format, type), stride = image_stride(width, pixel, store);
	uint32_t rows = store->image_height ? store->image_height : height;
	return (images ? store->skip_images * rows * stride : 0) + store->skip_rows * stride +
	       store->skip_pixels * pixel;
}

static const void *first_pixel(const void *pixels, GLsizei width, GLsizei height, GLenum format,
			       GLenum type, bool images)
{
	if (!pixels && !current->unpack_buffer)
		return NULL;
	return (const char *)pixels +
	       image_skip(width, height, format, type, &current->unpack, images);
}

/* How the host packs what it reads. */
static const struct pixel_store host_pack = { .alignment = 4 };

#include "encode.gen.h"

/* Buffers and vertex arrays: tracked to tell client memory from offsets. */

GL_APICALL void GL_APIENTRY glBindBuffer(GLenum target, GLuint buffer)
{
	struct gl_context *gl = current;
	switch (target) {
	case GL_ARRAY_BUFFER: gl->array_buffer = buffer; break;
	case GL_ELEMENT_ARRAY_BUFFER: gl->vao->element_buffer = buffer; break;
	case GL_PIXEL_PACK_BUFFER: gl->pack_buffer = buffer; break;
	case GL_PIXEL_UNPACK_BUFFER: gl->unpack_buffer = buffer; break;
	}
	enc_glBindBuffer(target, buffer);
}

GL_APICALL void GL_APIENTRY glBindBufferBase(GLenum target, GLuint index, GLuint buffer)
{
	enc_glBindBufferBase(target, index, buffer);
}

GL_APICALL void GL_APIENTRY glBindBufferRange(GLenum target, GLuint index, GLuint buffer,
					      GLintptr offset, GLsizeiptr size)
{
	enc_glBindBufferRange(target, index, buffer, offset, size);
}

GL_APICALL void GL_APIENTRY glDeleteBuffers(GLsizei n, const GLuint *buffers)
{
	struct gl_context *gl = current;
	for (GLsizei i = 0; i < n; i++) {
		if (!buffers[i])
			continue;
		if (gl->array_buffer == buffers[i]) gl->array_buffer = 0;
		if (gl->pack_buffer == buffers[i]) gl->pack_buffer = 0;
		if (gl->unpack_buffer == buffers[i]) gl->unpack_buffer = 0;
		if (gl->vao->element_buffer == buffers[i]) gl->vao->element_buffer = 0;
	}
	enc_glDeleteBuffers(n, buffers);
}

/* What the host never hears of. Applying skips here spares sending what they
 * skip, and glReadPixels() must not touch the gaps between rows. */
static GLint *guest_pixel_store(struct gl_context *gl, GLenum pname)
{
	switch (pname) {
	case GL_PACK_ALIGNMENT: return &gl->pack.alignment;
	case GL_PACK_ROW_LENGTH: return &gl->pack.row_length;
	case GL_PACK_SKIP_PIXELS: return &gl->pack.skip_pixels;
	case GL_PACK_SKIP_ROWS: return &gl->pack.skip_rows;
	case GL_UNPACK_SKIP_PIXELS: return &gl->unpack.skip_pixels;
	case GL_UNPACK_SKIP_ROWS: return &gl->unpack.skip_rows;
	case GL_UNPACK_SKIP_IMAGES: return &gl->unpack.skip_images;
	default: return NULL;
	}
}

GL_APICALL void GL_APIENTRY glPixelStorei(GLenum pname, GLint param)
{
	struct gl_context *gl = current;
	GLint *own = guest_pixel_store(gl, pname);
	if (own) {
		if (param < 0 || (pname == GL_PACK_ALIGNMENT &&
				  param != 1 && param != 2 && param != 4 && param != 8))
			gl_error(GL_INVALID_VALUE);
		else
			*own = param;
		return;
	}
	switch (pname) {
	case GL_UNPACK_ALIGNMENT: gl->unpack.alignment = param; break;
	case GL_UNPACK_ROW_LENGTH: gl->unpack.row_length = param; break;
	case GL_UNPACK_IMAGE_HEIGHT: gl->unpack.image_height = param; break;
	}
	enc_glPixelStorei(pname, param);
}

GL_APICALL void GL_APIENTRY glBindVertexArray(GLuint name)
{
	struct gl_context *gl = current;
	struct gl_vao **slot = &gl->default_vao.next;
	if (name) {
		while (*slot && (*slot)->name != name)
			slot = &(*slot)->next;
		if (!*slot) {
			*slot = calloc(1, sizeof(**slot));
			(*slot)->name = name;
		}
	}
	gl->vao = name ? *slot : &gl->default_vao;
	enc_glBindVertexArray(name);
}

GL_APICALL void GL_APIENTRY glDeleteVertexArrays(GLsizei n, const GLuint *names)
{
	struct gl_context *gl = current;
	for (GLsizei i = 0; i < n; i++) {
		struct gl_vao **slot = &gl->default_vao.next;
		while (*slot && (*slot)->name != names[i])
			slot = &(*slot)->next;
		if (!names[i] || !*slot)
			continue;
		struct gl_vao *vao = *slot;
		if (gl->vao == vao)
			gl->vao = &gl->default_vao;
		*slot = vao->next;
		free(vao);
	}
	enc_glDeleteVertexArrays(n, names);
}

GL_APICALL void GL_APIENTRY glEnableVertexAttribArray(GLuint index)
{
	if (index >= MAX_ATTRIBS)
		return gl_error(GL_INVALID_VALUE);
	current->vao->attribs[index].enabled = 1;
	enc_glEnableVertexAttribArray(index);
}

GL_APICALL void GL_APIENTRY glDisableVertexAttribArray(GLuint index)
{
	if (index >= MAX_ATTRIBS)
		return gl_error(GL_INVALID_VALUE);
	current->vao->attribs[index].enabled = 0;
	enc_glDisableVertexAttribArray(index);
}

static void attrib_pointer(GLuint index, struct gl_attrib attrib)
{
	struct gl_context *gl = current;
	if (index >= MAX_ATTRIBS)
		return gl_error(GL_INVALID_VALUE);
	attrib.enabled = gl->vao->attribs[index].enabled;
	attrib.buffer = gl->array_buffer;
	gl->vao->attribs[index] = attrib;
	if (!attrib.buffer)
		return; /* sent by the draw call that uses it */
	if (attrib.integer)
		enc_glVertexAttribIPointer(index, attrib.size, attrib.type, attrib.stride,
					   attrib.pointer);
	else
		enc_glVertexAttribPointer(index, attrib.size, attrib.type, attrib.normalized,
					  attrib.stride, attrib.pointer);
}

GL_APICALL void GL_APIENTRY glVertexAttribPointer(GLuint index, GLint size, GLenum type,
						  GLboolean normalized, GLsizei stride,
						  const void *pointer)
{
	attrib_pointer(index, (struct gl_attrib){ .pointer = pointer, .size = size, .type = type,
						  .normalized = normalized, .stride = stride });
}

GL_APICALL void GL_APIENTRY glVertexAttribIPointer(GLuint index, GLint size, GLenum type,
						   GLsizei stride, const void *pointer)
{
	attrib_pointer(index, (struct gl_attrib){ .pointer = pointer, .size = size, .type = type,
						  .stride = stride, .integer = 1 });
}

static bool has_client_arrays(const struct gl_vao *vao)
{
	for (int i = 0; i < MAX_ATTRIBS; i++)
		if (vao->attribs[i].enabled && !vao->attribs[i].buffer)
			return true;
	return false;
}

static GLuint stream_buffer(struct gl_context *gl, int slot)
{
	if (!gl->stream_buffers[slot])
		glGenBuffers(1, &gl->stream_buffers[slot]);
	return gl->stream_buffers[slot];
}

GL_APICALL void GL_APIENTRY glBufferSubData(GLenum target, GLintptr offset, GLsizeiptr size,
					    const void *data)
{
	if (size < 0)
		return gl_error(GL_INVALID_VALUE);
	GLsizeiptr done = 0;
	do {
		GLsizeiptr piece = MIN(size - done, MAX_UPLOAD);
		enc_glBufferSubData(target, offset + done, piece, (const char *)data + done);
		done += piece;
	} while (done < size);
}

GL_APICALL void GL_APIENTRY glBufferData(GLenum target, GLsizeiptr size, const void *data,
					 GLenum usage)
{
	if (size < 0)
		return gl_error(GL_INVALID_VALUE);
	bool split = data && size > MAX_UPLOAD;
	enc_glBufferData(target, size, split ? NULL : data, usage);
	if (split)
		glBufferSubData(target, 0, size, data);
}

static void read_buffer(GLenum target, GLintptr offset, GLsizeiptr size, void *data)
{
	for (GLsizeiptr done = 0; done < size; done += MAX_READ)
		enc_lgGetBufferSubData(target, offset + done, MIN(size - done, MAX_READ),
				       (char *)data + done);
}

/* Copies the first `count` vertices of every client array into buffers. */
static void upload_arrays(GLsizei count)
{
	struct gl_context *gl = current;
	for (int i = 0; i < MAX_ATTRIBS; i++) {
		struct gl_attrib *a = &gl->vao->attribs[i];
		if (!a->enabled || a->buffer)
			continue;
		uint32_t element = a->type == GL_INT_2_10_10_10_REV ||
				   a->type == GL_UNSIGNED_INT_2_10_10_10_REV
			? 4 : a->size * type_size(a->type);
		uint32_t stride = a->stride ? a->stride : element;
		enc_glBindBuffer(GL_ARRAY_BUFFER, stream_buffer(gl, i));
		glBufferData(GL_ARRAY_BUFFER, count ? (count - 1) * stride + element : 0,
			     a->pointer, GL_STREAM_DRAW);
		if (a->integer)
			enc_glVertexAttribIPointer(i, a->size, a->type, stride, 0);
		else
			enc_glVertexAttribPointer(i, a->size, a->type, a->normalized, stride, 0);
	}
	enc_glBindBuffer(GL_ARRAY_BUFFER, gl->array_buffer);
}

static GLsizei vertices_used(GLsizei count, GLenum type, const void *indices)
{
	uint32_t max = 0;
	for (GLsizei i = 0; i < count; i++) {
		uint32_t index = type == GL_UNSIGNED_BYTE ? ((const uint8_t *)indices)[i]
			: type == GL_UNSIGNED_SHORT ? ((const uint16_t *)indices)[i]
			: ((const uint32_t *)indices)[i];
		if (index > max)
			max = index;
	}
	return count ? max + 1 : 0;
}

/* Returns the offset to draw from after moving client memory into buffers. */
static const void *prepare_elements(GLsizei count, GLenum type, const void *indices)
{
	struct gl_context *gl = current;
	uint32_t size = count * type_size(type);
	if (has_client_arrays(gl->vao)) {
		void *copy = NULL;
		if (gl->vao->element_buffer) {
			copy = malloc(size);
			read_buffer(GL_ELEMENT_ARRAY_BUFFER, (GLintptr)indices, size, copy);
		}
		upload_arrays(vertices_used(count, type, copy ? copy : indices));
		free(copy);
	}
	if (gl->vao->element_buffer)
		return indices;
	enc_glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, stream_buffer(gl, MAX_ATTRIBS));
	glBufferData(GL_ELEMENT_ARRAY_BUFFER, size, indices, GL_STREAM_DRAW);
	return 0;
}

static void finish_elements(void)
{
	if (!current->vao->element_buffer)
		enc_glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, 0);
}

GL_APICALL void GL_APIENTRY glDrawArrays(GLenum mode, GLint first, GLsizei count)
{
	if (has_client_arrays(current->vao))
		upload_arrays(first + count);
	enc_glDrawArrays(mode, first, count);
}

GL_APICALL void GL_APIENTRY glDrawArraysInstanced(GLenum mode, GLint first, GLsizei count,
						  GLsizei instances)
{
	if (has_client_arrays(current->vao))
		upload_arrays(first + count);
	enc_glDrawArraysInstanced(mode, first, count, instances);
}

GL_APICALL void GL_APIENTRY glDrawElements(GLenum mode, GLsizei count, GLenum type,
					   const void *indices)
{
	enc_glDrawElements(mode, count, type, prepare_elements(count, type, indices));
	finish_elements();
}

GL_APICALL void GL_APIENTRY glDrawRangeElements(GLenum mode, GLuint start, GLuint end,
						GLsizei count, GLenum type, const void *indices)
{
	(void)start, (void)end; /* hints; WebGL2 only checks them */
	glDrawElements(mode, count, type, indices);
}

GL_APICALL void GL_APIENTRY glDrawElementsInstanced(GLenum mode, GLsizei count, GLenum type,
						    const void *indices, GLsizei instances)
{
	enc_glDrawElementsInstanced(mode, count, type, prepare_elements(count, type, indices),
				    instances);
	finish_elements();
}

/* Mapped buffers are private copies, written back when flushed or unmapped. */

static struct gl_mapping *mapping(GLenum target)
{
	static const GLenum targets[] = {
		GL_ARRAY_BUFFER, GL_ELEMENT_ARRAY_BUFFER, GL_COPY_READ_BUFFER, GL_COPY_WRITE_BUFFER,
		GL_PIXEL_PACK_BUFFER, GL_PIXEL_UNPACK_BUFFER, GL_TRANSFORM_FEEDBACK_BUFFER,
		GL_UNIFORM_BUFFER,
	};
	for (int i = 0; i < 8; i++)
		if (targets[i] == target)
			return &current->mappings[i];
	gl_error(GL_INVALID_ENUM);
	return NULL;
}

GL_APICALL void *GL_APIENTRY glMapBufferRange(GLenum target, GLintptr offset, GLsizeiptr length,
					      GLbitfield access)
{
	struct gl_mapping *map = mapping(target);
	if (!map)
		return NULL;
	if (map->data || length <= 0) {
		gl_error(GL_INVALID_OPERATION);
		return NULL;
	}
	*map = (struct gl_mapping){ malloc(length), offset, length, access };
	/* Bytes the program does not write must survive the copy back. */
	bool whole = !(access & (GL_MAP_INVALIDATE_RANGE_BIT | GL_MAP_INVALIDATE_BUFFER_BIT |
				 GL_MAP_FLUSH_EXPLICIT_BIT));
	if (map->data && ((access & GL_MAP_READ_BIT) || whole))
		read_buffer(target, offset, length, map->data);
	return map->data;
}

GL_APICALL void GL_APIENTRY glFlushMappedBufferRange(GLenum target, GLintptr offset,
						     GLsizeiptr length)
{
	struct gl_mapping *map = mapping(target);
	if (map && map->data)
		glBufferSubData(target, map->offset + offset, length, (char *)map->data + offset);
}

GL_APICALL GLboolean GL_APIENTRY glUnmapBuffer(GLenum target)
{
	struct gl_mapping *map = mapping(target);
	if (!map || !map->data) {
		gl_error(GL_INVALID_OPERATION);
		return GL_FALSE;
	}
	if ((map->access & (GL_MAP_WRITE_BIT | GL_MAP_FLUSH_EXPLICIT_BIT)) == GL_MAP_WRITE_BIT)
		glBufferSubData(target, map->offset, map->length, map->data);
	free(map->data);
	map->data = NULL;
	return GL_TRUE;
}

GL_APICALL void *GL_APIENTRY glMapBufferOES(GLenum target, GLenum access)
{
	GLint size = 0;
	(void)access;
	glGetBufferParameteriv(target, GL_BUFFER_SIZE, &size);
	return glMapBufferRange(target, 0, size, GL_MAP_WRITE_BIT);
}

GL_APICALL GLboolean GL_APIENTRY glUnmapBufferOES(GLenum target) { return glUnmapBuffer(target); }

GL_APICALL void GL_APIENTRY glGetBufferPointerv(GLenum target, GLenum pname, void **params)
{
	struct gl_mapping *map = mapping(target);
	(void)pname;
	if (map)
		*params = map->data;
}

GL_APICALL void GL_APIENTRY glGetVertexAttribPointerv(GLuint index, GLenum pname, void **pointer)
{
	(void)pname;
	if (index < MAX_ATTRIBS)
		*pointer = (void *)current->vao->attribs[index].pointer;
}

/* Texture uploads. `pixels` is an offset when an unpack buffer is bound. */

static bool must_split(const void *pixels, GLsizei width, GLsizei height, GLsizei depth,
		       GLenum format, GLenum type)
{
	return pixels && !current->unpack_buffer &&
	       image_size(width, height, depth, format, type, &current->unpack) > MAX_UPLOAD;
}

static void upload_2d(GLenum target, GLint level, GLint x, GLint y, GLsizei width, GLsizei height,
		      GLenum format, GLenum type, const char *pixels)
{
	uint32_t stride = image_stride(width, pixel_size(format, type), &current->unpack);
	GLsizei rows = height, row = 0;
	if (must_split(pixels, width, height, 1, format, type))
		rows = MAX(MAX_UPLOAD / stride, 1);
	do {
		enc_glTexSubImage2D(target, level, x, y + row, width, MIN(rows, height - row),
				    format, type, pixels + row * stride);
		row += rows;
	} while (row < height);
}

/* A command has either whole images or rows of one. */
static void upload_3d(GLenum target, GLint level, GLint x, GLint y, GLint z, GLsizei width,
		      GLsizei height, GLsizei depth, GLenum format, GLenum type,
		      const char *pixels)
{
	const struct pixel_store *store = &current->unpack;
	uint32_t stride = image_stride(width, pixel_size(format, type), store);
	uint32_t image = (store->image_height ? store->image_height : height) * stride;
	GLsizei images = depth, rows = height;
	if (must_split(pixels, width, height, depth, format, type)) {
		images = MAX(MAX_UPLOAD / image, 1);
		if (image > MAX_UPLOAD)
			rows = MAX(MAX_UPLOAD / stride, 1);
	}
	GLsizei i = 0;
	do {
		GLsizei row = 0;
		do {
			enc_glTexSubImage3D(target, level, x, y + row, z + i, width,
					    MIN(rows, height - row), MIN(images, depth - i),
					    format, type, pixels + i * image + row * stride);
			row += rows;
		} while (row < height);
		i += images;
	} while (i < depth);
}

GL_APICALL void GL_APIENTRY glTexSubImage2D(GLenum target, GLint level, GLint xoffset,
					    GLint yoffset, GLsizei width, GLsizei height,
					    GLenum format, GLenum type, const void *pixels)
{
	upload_2d(target, level, xoffset, yoffset, width, height, format, type,
		  first_pixel(pixels, width, height, format, type, false));
}

GL_APICALL void GL_APIENTRY glTexSubImage3D(GLenum target, GLint level, GLint xoffset,
					    GLint yoffset, GLint zoffset, GLsizei width,
					    GLsizei height, GLsizei depth, GLenum format,
					    GLenum type, const void *pixels)
{
	upload_3d(target, level, xoffset, yoffset, zoffset, width, height, depth, format, type,
		  first_pixel(pixels, width, height, format, type, true));
}

GL_APICALL void GL_APIENTRY glTexImage2D(GLenum target, GLint level, GLint internalformat,
					 GLsizei width, GLsizei height, GLint border,
					 GLenum format, GLenum type, const void *pixels)
{
	pixels = first_pixel(pixels, width, height, format, type, false);
	bool split = must_split(pixels, width, height, 1, format, type);
	enc_glTexImage2D(target, level, internalformat, width, height, border, format, type,
			 split ? NULL : pixels);
	if (split)
		upload_2d(target, level, 0, 0, width, height, format, type, pixels);
}

GL_APICALL void GL_APIENTRY glTexImage3D(GLenum target, GLint level, GLint internalformat,
					 GLsizei width, GLsizei height, GLsizei depth,
					 GLint border, GLenum format, GLenum type,
					 const void *pixels)
{
	pixels = first_pixel(pixels, width, height, format, type, true);
	bool split = must_split(pixels, width, height, depth, format, type);
	enc_glTexImage3D(target, level, internalformat, width, height, depth, border, format,
			 type, split ? NULL : pixels);
	if (split)
		upload_3d(target, level, 0, 0, 0, width, height, depth, format, type, pixels);
}

/* Reading back, finishing and errors. */

GL_APICALL void GL_APIENTRY glReadPixels(GLint x, GLint y, GLsizei width, GLsizei height,
					 GLenum format, GLenum type, void *pixels)
{
	const struct pixel_store *pack = &current->pack;
	char *to = (char *)pixels + image_skip(width, height, format, type, pack, false);
	if (current->pack_buffer) {
		enc_glPixelStorei(GL_PACK_ALIGNMENT, pack->alignment);
		enc_glPixelStorei(GL_PACK_ROW_LENGTH, pack->row_length);
		enc_lgReadPixelsToBuffer(x, y, width, height, format, type, (GLuint)(uintptr_t)to);
		enc_glPixelStorei(GL_PACK_ALIGNMENT, host_pack.alignment);
		enc_glPixelStorei(GL_PACK_ROW_LENGTH, host_pack.row_length);
		return;
	}
	uint32_t pixel = pixel_size(format, type), row = width * pixel;
	uint32_t stride = image_stride(width, pixel, pack);
	uint32_t host_stride = image_stride(width, pixel, &host_pack);
	if (stride == row && host_stride == row) {
		enc_glReadPixels(x, y, width, height, format, type, to);
		return;
	}
	char *rows = width > 0 && height > 0 ? malloc(host_stride * height) : NULL;
	enc_glReadPixels(x, y, width, height, format, type, rows);
	for (GLsizei i = 0; rows && i < height; i++)
		memcpy(to + i * stride, rows + i * host_stride, row);
	free(rows);
}

GL_APICALL void GL_APIENTRY glReadnPixelsKHR(GLint x, GLint y, GLsizei width, GLsizei height,
					    GLenum format, GLenum type, GLsizei size, void *pixels)
{
	if (!current->pack_buffer &&
	    image_skip(width, height, format, type, &current->pack, false) +
	    image_size(width, height, 1, format, type, &current->pack) > (uint32_t)size)
		gl_error(GL_INVALID_OPERATION);
	else
		glReadPixels(x, y, width, height, format, type, pixels);
}

GL_APICALL GLenum GL_APIENTRY glGetError(void)
{
	GLenum error = enc_glGetError();
	if (current->error) {
		error = current->error;
		current->error = GL_NO_ERROR;
	}
	return error;
}

GL_APICALL GLenum GL_APIENTRY glGetGraphicsResetStatusKHR(void)
{
	if (!current->notify_reset)
		return GL_NO_ERROR;
	enc_lgSync();
	return current->lost ? GL_UNKNOWN_CONTEXT_RESET_KHR : GL_NO_ERROR;
}

GL_APICALL void GL_APIENTRY glGetIntegerv(GLenum pname, GLint *data)
{
	const GLint *own = guest_pixel_store(current, pname);
	if (own)
		*data = *own;
	else if (pname == GL_RESET_NOTIFICATION_STRATEGY_KHR)
		*data = current->notify_reset ? GL_LOSE_CONTEXT_ON_RESET_KHR : GL_NO_RESET_NOTIFICATION_KHR;
	else
		enc_glGetIntegerv(pname, data);
}

static void get_uniform(GLuint program, GLint location, GLenum type, GLsizei size, void *params)
{
	uint32_t values[16]; /* the largest is a 4x4 matrix */
	GLsizei length = enc_lgGetUniform(program, location, type, values) * 4;
	if (length > size)
		gl_error(GL_INVALID_OPERATION);
	else
		memcpy(params, values, length);
}

#define GET_UNIFORM(suffix, ctype, type) \
	GL_APICALL void GL_APIENTRY glGetnUniform##suffix##KHR(GLuint program, GLint location, \
							       GLsizei size, ctype *params) \
	{ get_uniform(program, location, type, size, params); } \
	GL_APICALL void GL_APIENTRY glGetUniform##suffix(GLuint program, GLint location, ctype *params) \
	{ get_uniform(program, location, type, 16 * sizeof(*params), params); }
GET_UNIFORM(fv, GLfloat, GL_FLOAT)
GET_UNIFORM(iv, GLint, GL_INT)
GET_UNIFORM(uiv, GLuint, GL_UNSIGNED_INT)

GL_APICALL void GL_APIENTRY glFlush(void)
{
	enc_glFlush();
	gl_flush_batch(current, 0);
}

GL_APICALL void GL_APIENTRY glFinish(void)
{
	enc_glFinish();
	enc_lgSync();
}

GL_APICALL GLsync GL_APIENTRY glFenceSync(GLenum condition, GLbitfield flags)
{
	(void)condition, (void)flags;
	GLuint id;
	gl_new_names(1, &id);
	enc_lgFenceSync(id);
	return (GLsync)(uintptr_t)id;
}

/* WebGL never blocks here and only updates a sync between tasks, so poll. */
GL_APICALL GLenum GL_APIENTRY glClientWaitSync(GLsync sync, GLbitfield flags, GLuint64 timeout)
{
	for (GLuint64 waited = 0;; waited += 1000000) {
		GLenum status = enc_glClientWaitSync(sync, flags, 0);
		if (status != GL_TIMEOUT_EXPIRED || waited >= timeout)
			return status;
		nanosleep(&(struct timespec){ .tv_nsec = 1000000 }, NULL);
	}
}

/* Objects whose names the generated code cannot allocate. */

GL_APICALL GLuint GL_APIENTRY glCreateShader(GLenum type)
{
	GLuint id;
	gl_new_names(1, &id);
	enc_lgCreateShader(type, id);
	return id;
}

GL_APICALL GLuint GL_APIENTRY glCreateProgram(void)
{
	GLuint id;
	gl_new_names(1, &id);
	enc_lgCreateProgram(id);
	return id;
}

static char *join(GLsizei count, const GLchar *const *strings, const GLint *lengths, bool list,
		  uint32_t *size)
{
	*size = 1;
	for (GLsizei i = 0; i < count; i++)
		*size += (lengths && lengths[i] >= 0 ? (size_t)lengths[i] : strlen(strings[i])) + list;
	char *joined = malloc(*size), *at = joined;
	for (GLsizei i = 0; i < count; i++) {
		size_t length = lengths && lengths[i] >= 0 ? (size_t)lengths[i] : strlen(strings[i]);
		memcpy(at, strings[i], length);
		at += length;
		if (list)
			*at++ = 0;
	}
	*at = 0;
	return joined;
}

GL_APICALL void GL_APIENTRY glShaderSource(GLuint shader, GLsizei count,
					   const GLchar *const *string, const GLint *length)
{
	uint32_t size;
	char *source = join(count, string, length, false, &size);
	enc_lgShaderSource(shader, source);
	free(source);
}

GL_APICALL void GL_APIENTRY glTransformFeedbackVaryings(GLuint program, GLsizei count,
							const GLchar *const *varyings, GLenum mode)
{
	uint32_t size;
	char *names = join(count, varyings, NULL, true, &size);
	enc_lgTransformFeedbackVaryings(program, mode, size, names);
	free(names);
}

GL_APICALL const GLubyte *GL_APIENTRY glGetString(GLenum name)
{
	unsigned slot = name == GL_SHADING_LANGUAGE_VERSION ? 4 : name - GL_VENDOR;
	if (slot > 4) {
		gl_error(GL_INVALID_ENUM);
		return NULL;
	}
	if (!current->strings[slot]) {
		char *buffer = malloc(8192);
		enc_lgGetString(name, 8192, buffer);
		current->strings[slot] = buffer;
	}
	return (const GLubyte *)current->strings[slot];
}

GL_APICALL const GLubyte *GL_APIENTRY glGetStringi(GLenum name, GLuint index)
{
	if (name != GL_EXTENSIONS || index >= 256) {
		gl_error(GL_INVALID_VALUE);
		return NULL;
	}
	if (!current->extensions[index]) {
		char buffer[128];
		enc_lgGetStringi(name, index, sizeof(buffer), buffer);
		current->extensions[index] = strdup(buffer);
	}
	return (const GLubyte *)current->extensions[index];
}

GL_APICALL void GL_APIENTRY glReleaseShaderCompiler(void) {}

/* Contexts and surfaces, for egl.c. */

/* The kernel does not say when the host could not make a context, but then
 * nothing answers. */
static bool answers(struct gl_transport *transport)
{
	uint32_t command = OP_lgSync | 1 << 10, reply[REPLY_HEADER / 4] = { 0 };
	return !transport->submit(transport, &command, sizeof(command), sizeof(reply)) &&
	       !transport->receive(transport, reply, sizeof(reply)) && reply[0] == 1;
}

/* While the host waits for its GPU to come back, new contexts are lost too. */
static struct gl_transport *connect_host(void)
{
	for (int waited = 0; waited < 10000; waited += 10) {
		struct gl_transport *transport = gl_drm_open();
		if (!transport || answers(transport))
			return transport;
		bool lost = transport->lost;
		transport->close(transport);
		if (!lost)
			return NULL;
		nanosleep(&(struct timespec){ .tv_nsec = 10 * 1000000 }, NULL);
	}
	return NULL;
}

struct gl_context *gl_context_create(bool notify_reset)
{
	struct gl_context *gl = calloc(1, sizeof(*gl));
	if (!gl)
		return NULL;
	gl->transport = connect_host();
	if (!gl->transport) {
		free(gl);
		return NULL;
	}
	gl->notify_reset = notify_reset;
	gl->next_name = 1;
	gl->pack.alignment = gl->unpack.alignment = 4;
	gl->vao = &gl->default_vao;
	return gl;
}

void gl_context_destroy(struct gl_context *gl)
{
	gl->transport->close(gl->transport);
	while (gl->default_vao.next) {
		struct gl_vao *next = gl->default_vao.next->next;
		free(gl->default_vao.next);
		gl->default_vao.next = next;
	}
	for (int i = 0; i < 8; i++)
		free(gl->strings[i]);
	for (int i = 0; i < 256; i++)
		free(gl->extensions[i]);
	free(gl->batch);
	free(gl->reply);
	free(gl);
}

void gl_surface(GLuint id, GLsizei width, GLsizei height)
{
	enc_lgSurface(id, width, height);
}

void gl_destroy_surface(GLuint id) { enc_lgDestroySurface(id); }
void gl_bind_surface(GLuint id) { enc_lgMakeCurrent(id); }

/* Lets one frame queue behind the one being drawn. */
void gl_swap(struct gl_context *gl, GLuint surface, GLuint resource)
{
	enc_lgSwap(surface, resource);
	if (gl->transport->frame(gl->transport, gl->batch, gl->batch_len))
		abort();
	check_lost(gl);
	gl->bytes += gl->batch_len;
	gl->batch_len = 0;
}

int gl_fence(struct gl_context *gl)
{
	if (!gl->transport->fence)
		return -1;
	int fd = gl->transport->fence(gl->transport, gl->batch, gl->batch_len);
	gl->bytes += gl->batch_len;
	gl->batch_len = 0;
	return fd;
}

static GLuint image_resource(struct gl_image *image)
{
	int fd = current->transport->drm_fd;
	if (image->handle && image->fd != fd) {
		gl_drm_close(image->fd, image->handle);
		image->handle = 0;
	}
	if (!image->handle) {
		image->fd = fd;
		image->handle = gl_drm_import(fd, image->dmabuf, &image->resource);
	}
	if (!image->handle)
		current->error = GL_INVALID_OPERATION;
	return image->handle ? image->resource : 0;
}

GL_APICALL void GL_APIENTRY glEGLImageTargetTexture2DOES(GLenum target, GLeglImageOES image)
{
	GLuint resource = image_resource(image);
	if (resource)
		enc_lgImageTexture(target, resource);
}

GL_APICALL void GL_APIENTRY glEGLImageTargetRenderbufferStorageOES(GLenum target, GLeglImageOES image)
{
	(void)target;
	GLuint resource = image_resource(image);
	if (resource)
		enc_lgImageRenderbuffer(resource);
}

static const struct { const char *name; void *proc; } procs[] = {
	{ "glEGLImageTargetTexture2DOES", (void *)glEGLImageTargetTexture2DOES },
	{ "glEGLImageTargetRenderbufferStorageOES", (void *)glEGLImageTargetRenderbufferStorageOES },
	{ "glMapBufferOES", (void *)glMapBufferOES },
	{ "glUnmapBufferOES", (void *)glUnmapBufferOES },
	{ "glGetGraphicsResetStatusKHR", (void *)glGetGraphicsResetStatusKHR },
	{ "glReadnPixelsKHR", (void *)glReadnPixelsKHR },
	{ "glGetnUniformfvKHR", (void *)glGetnUniformfvKHR },
	{ "glGetnUniformivKHR", (void *)glGetnUniformivKHR },
	{ "glGetnUniformuivKHR", (void *)glGetnUniformuivKHR },
#include "procs.gen.h"
};

void *gl_proc_address(const char *name)
{
	for (size_t i = 0; i < sizeof(procs) / sizeof(*procs); i++)
		if (!strcmp(procs[i].name, name))
			return procs[i].proc;
	return NULL;
}
