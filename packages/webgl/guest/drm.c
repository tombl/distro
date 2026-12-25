/* SPDX-License-Identifier: MIT */
/* Carries GL batches in virtio-gpu's SUBMIT_3D, through the kernel's driver.
 *
 * There is no mmap() of device memory here, so results come back through a
 * memfd: udmabuf turns its pages into a dma-buf, importing that gives the host
 * a resource it writes to in place, and pread() copies the result out. */
#define _GNU_SOURCE
#include <drm-uapi/drm.h>
#include <drm-uapi/virtgpu_drm.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/memfd.h>
#include <linux/udmabuf.h>
#include <poll.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include "gl.h"

/* The host's command stream. Not a registered virtio-gpu capset. */
#define CAPSET_LOWLAND_GL 63
#define PAGE 65536

/* Fences signal in order within a ring. A frame's waits for the display, so
 * frames have a ring of their own, and replies do not wait for them. */
enum { RING_REPLIES, RING_FRAMES, RINGS };

int memfd_create(const char *, unsigned); /* musl hides it on wasm */

struct drm_transport {
	struct gl_transport base;
	int fd, reply_fd, frame_fence;
	uint32_t reply_handle, reply_resource, reply_size;
	uint8_t *buffer;
	uint32_t buffer_size;
};

static int drm_ioctl(int fd, unsigned long request, void *arg)
{
	int ret;
	do
		ret = ioctl(fd, request, arg);
	while (ret < 0 && (errno == EINTR || errno == EAGAIN));
	return ret;
}

static void close_handle(int fd, uint32_t handle)
{
	if (handle)
		drm_ioctl(fd, DRM_IOCTL_GEM_CLOSE, &(struct drm_gem_close){ .handle = handle });
}

struct handle {
	int fd, users;
	uint32_t handle;
	struct handle *next;
};
static struct handle *handles;
static pthread_mutex_t handles_lock = PTHREAD_MUTEX_INITIALIZER;

static struct handle **find_handle(int fd, uint32_t handle)
{
	struct handle **slot = &handles;
	while (*slot && ((*slot)->fd != fd || (*slot)->handle != handle))
		slot = &(*slot)->next;
	return slot;
}

static void use_handle(int fd, uint32_t handle)
{
	struct handle **slot = find_handle(fd, handle);
	if (!*slot) {
		*slot = malloc(sizeof(**slot));
		**slot = (struct handle){ .fd = fd, .handle = handle };
	}
	(*slot)->users++;
}

void gl_drm_close(int fd, uint32_t handle)
{
	pthread_mutex_lock(&handles_lock);
	struct handle **slot = find_handle(fd, handle), *found = *slot;
	if (found && !--found->users) {
		*slot = found->next;
		free(found);
		close_handle(fd, handle);
	}
	pthread_mutex_unlock(&handles_lock);
}

uint32_t gl_drm_import(int fd, int dmabuf, uint32_t *resource)
{
	struct drm_prime_handle prime = { .fd = dmabuf };
	pthread_mutex_lock(&handles_lock);
	int failed = drm_ioctl(fd, DRM_IOCTL_PRIME_FD_TO_HANDLE, &prime);
	if (!failed)
		use_handle(fd, prime.handle);
	pthread_mutex_unlock(&handles_lock);
	if (failed)
		return 0;
	struct drm_virtgpu_resource_info info = { .bo_handle = prime.handle };
	if (drm_ioctl(fd, DRM_IOCTL_VIRTGPU_RESOURCE_INFO, &info)) {
		gl_drm_close(fd, prime.handle);
		return 0;
	}
	*resource = info.res_handle;
	return prime.handle;
}

uint32_t gl_drm_create(int fd, uint32_t width, uint32_t height, uint32_t format, uint32_t *resource)
{
	/* The host has the pixels, so the kernel's own pages for them are wasted.
	 * But compositors compare the dma-buf's size with its stride and height.
	 * A HOST3D blob would have a size without pages. */
	struct drm_virtgpu_resource_create create = {
		.target = 2, .format = format, .width = width, .height = height,
		.depth = 1, .array_size = 1, .stride = width * 4,
		.size = width * height * 4,
	};
	if (drm_ioctl(fd, DRM_IOCTL_VIRTGPU_RESOURCE_CREATE, &create))
		return 0;
	pthread_mutex_lock(&handles_lock);
	use_handle(fd, create.bo_handle);
	pthread_mutex_unlock(&handles_lock);
	*resource = create.res_handle;
	return create.bo_handle;
}

int gl_drm_export(int fd, uint32_t handle)
{
	struct drm_prime_handle prime = { .handle = handle, .flags = DRM_CLOEXEC | DRM_RDWR };
	return drm_ioctl(fd, DRM_IOCTL_PRIME_HANDLE_TO_FD, &prime) ? -1 : prime.fd;
}

static int grow_reply(struct drm_transport *t, uint32_t need)
{
	uint32_t size = (need + PAGE - 1) & -PAGE;
	int device = open("/dev/udmabuf", O_RDWR | O_CLOEXEC);
	int memory = memfd_create("gl-reply", MFD_CLOEXEC | MFD_ALLOW_SEALING);
	int dmabuf = -1;
	if (device >= 0 && memory >= 0 && !ftruncate(memory, size) &&
	    !fcntl(memory, F_ADD_SEALS, F_SEAL_SHRINK))
		dmabuf = ioctl(device, UDMABUF_CREATE, &(struct udmabuf_create){
			.memfd = memory, .flags = UDMABUF_FLAGS_CLOEXEC, .size = size });
	if (device >= 0)
		close(device);
	uint32_t resource, handle = dmabuf < 0 ? 0 : gl_drm_import(t->fd, dmabuf, &resource);
	if (dmabuf >= 0)
		close(dmabuf);
	if (!handle) {
		if (memory >= 0)
			close(memory);
		return -1;
	}
	if (t->reply_handle)
		gl_drm_close(t->fd, t->reply_handle);
	if (t->reply_fd >= 0)
		close(t->reply_fd);
	t->reply_fd = memory;
	t->reply_handle = handle;
	t->reply_resource = resource;
	t->reply_size = size;
	return 0;
}

static int execute(struct drm_transport *t, const void *cmds, uint32_t len, uint32_t reply_len,
		   uint32_t ring, int *fence)
{
	if (reply_len > t->reply_size && grow_reply(t, reply_len))
		return -1;
	if (len + 8 > t->buffer_size) {
		t->buffer_size = len + 8;
		free(t->buffer);
		if (!(t->buffer = malloc(t->buffer_size)))
			return -1;
	}
	uint32_t header[2] = { reply_len ? t->reply_resource : 0, reply_len };
	memcpy(t->buffer, header, 8);
	memcpy(t->buffer + 8, cmds, len);
	struct drm_virtgpu_execbuffer exec = {
		.command = (uintptr_t)t->buffer, .size = len + 8,
		.bo_handles = (uintptr_t)&t->reply_handle, .num_bo_handles = reply_len ? 1 : 0,
		.flags = VIRTGPU_EXECBUF_RING_IDX | (fence ? VIRTGPU_EXECBUF_FENCE_FD_OUT : 0),
		.fence_fd = -1, .ring_idx = ring,
	};
	if (drm_ioctl(t->fd, DRM_IOCTL_VIRTGPU_EXECBUFFER, &exec))
		return -1;
	if (fence)
		*fence = exec.fence_fd;
	return 0;
}

static int drm_submit(struct gl_transport *base, const void *cmds, uint32_t len, uint32_t reply_len)
{
	return execute((struct drm_transport *)base, cmds, len, reply_len, RING_REPLIES, NULL);
}

/* Copies the last reply out. */
static int read_reply(struct drm_transport *t, void *reply, uint32_t len)
{
	if (pread(t->reply_fd, reply, len, 0) != (ssize_t)len)
		return -1;
	t->base.lost = ((uint32_t *)reply)[1];
	return 0;
}

static int drm_receive(struct gl_transport *base, void *reply, uint32_t len)
{
	struct drm_transport *t = (struct drm_transport *)base;
	struct drm_virtgpu_3d_wait wait = { .handle = t->reply_handle };
	while (drm_ioctl(t->fd, DRM_IOCTL_VIRTGPU_WAIT, &wait))
		if (errno != EBUSY)
			return -1;
	return read_reply(t, reply, len);
}

static void wait_fence(struct drm_transport *t)
{
	if (t->frame_fence < 0)
		return;
	struct pollfd fence = { .fd = t->frame_fence, .events = POLLIN };
	while (poll(&fence, 1, -1) < 0 && errno == EINTR)
		;
	close(t->frame_fence);
	t->frame_fence = -1;
}

static int drm_frame(struct gl_transport *base, const void *cmds, uint32_t len)
{
	struct drm_transport *t = (struct drm_transport *)base;
	uint32_t header[REPLY_HEADER / 4];
	int fence;
	if (execute(t, cmds, len, REPLY_HEADER, RING_FRAMES, &fence))
		return -1;
	wait_fence(t);
	t->frame_fence = fence;
	return read_reply(t, header, REPLY_HEADER);
}

static int drm_fence(struct gl_transport *base, const void *cmds, uint32_t len)
{
	int fence;
	return execute((struct drm_transport *)base, cmds, len, 0, RING_REPLIES, &fence)
		       ? -1 : fence;
}

static void drm_close(struct gl_transport *base)
{
	struct drm_transport *t = (struct drm_transport *)base;
	if (t->frame_fence >= 0)
		close(t->frame_fence);
	if (t->reply_fd >= 0)
		close(t->reply_fd);
	close(t->fd);
	free(t->buffer);
	free(t);
}

struct gl_transport *gl_drm_open(void)
{
	int fd = open("/dev/dri/renderD128", O_RDWR | O_CLOEXEC);
	if (fd < 0)
		return NULL;
	struct drm_virtgpu_context_set_param params[] = {
		{ VIRTGPU_CONTEXT_PARAM_CAPSET_ID, CAPSET_LOWLAND_GL },
		{ VIRTGPU_CONTEXT_PARAM_NUM_RINGS, RINGS },
	};
	struct drm_virtgpu_context_init init = {
		.num_params = sizeof(params) / sizeof(*params), .ctx_set_params = (uintptr_t)params,
	};
	if (drm_ioctl(fd, DRM_IOCTL_VIRTGPU_CONTEXT_INIT, &init)) {
		close(fd);
		return NULL;
	}
	struct drm_transport *t = calloc(1, sizeof(*t));
	*t = (struct drm_transport){
		.base = { drm_submit, drm_receive, drm_frame, drm_fence, drm_close, fd, false },
		.fd = fd, .reply_fd = -1, .frame_fence = -1,
	};
	return &t->base;
}
