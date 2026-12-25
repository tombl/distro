/* SPDX-License-Identifier: MIT */
/* libgbm over virtio-gpu resources whose pixels the host keeps. There is no
 * CPU access: gbm_bo_map() and gbm_bo_write() fail. */
#include <drm-uapi/drm_fourcc.h>
#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "gbm-lowland.h"

int gbm_device_get_fd(struct gbm_device *gbm) { return gbm->fd; }
const char *gbm_device_get_backend_name(struct gbm_device *gbm) { (void)gbm; return "lowland"; }

struct gbm_device *gbm_create_device(int fd)
{
	struct gbm_device *gbm = malloc(sizeof(*gbm));
	*gbm = (struct gbm_device){ .fd = fd };
	return gbm;
}

void gbm_device_destroy(struct gbm_device *gbm) { free(gbm); }

static uint32_t host_format(uint32_t format)
{
	switch (format) {
	case GBM_BO_FORMAT_ARGB8888: case DRM_FORMAT_ARGB8888: return 1;
	case GBM_BO_FORMAT_XRGB8888: case DRM_FORMAT_XRGB8888: return 2;
	case DRM_FORMAT_ABGR8888: return 67;
	case DRM_FORMAT_XBGR8888: return 134;
	}
	return 0;
}

int gbm_device_is_format_supported(struct gbm_device *gbm, uint32_t format, uint32_t flags)
{
	(void)gbm;
	return host_format(format) && !(flags & (GBM_BO_USE_WRITE | GBM_BO_USE_CURSOR));
}

int gbm_device_get_format_modifier_plane_count(struct gbm_device *gbm, uint32_t format,
					       uint64_t modifier)
{
	(void)gbm;
	return host_format(format) && modifier == DRM_FORMAT_MOD_LINEAR ? 1 : -1;
}

struct gbm_bo *gbm_bo_create(struct gbm_device *gbm, uint32_t width, uint32_t height,
			     uint32_t format, uint32_t flags)
{
	if (!gbm_device_is_format_supported(gbm, format, flags)) {
		errno = EINVAL;
		return NULL;
	}
	if (format == GBM_BO_FORMAT_ARGB8888) format = DRM_FORMAT_ARGB8888;
	if (format == GBM_BO_FORMAT_XRGB8888) format = DRM_FORMAT_XRGB8888;
	uint32_t resource, handle;
	handle = gl_drm_create(gbm->fd, width, height, host_format(format), &resource);
	if (!handle)
		return NULL;
	struct gbm_bo *bo = calloc(1, sizeof(*bo));
	*bo = (struct gbm_bo){ .gbm = gbm, .width = width, .height = height, .format = format,
			       .handle = handle };
	return bo;
}

struct gbm_bo *gbm_bo_create_with_modifiers2(struct gbm_device *gbm, uint32_t width, uint32_t height,
					     uint32_t format, const uint64_t *modifiers,
					     const unsigned count, uint32_t flags)
{
	for (unsigned i = 0; i < count; i++)
		if (modifiers[i] == DRM_FORMAT_MOD_LINEAR || modifiers[i] == DRM_FORMAT_MOD_INVALID)
			return gbm_bo_create(gbm, width, height, format, flags);
	errno = EINVAL;
	return NULL;
}

struct gbm_bo *gbm_bo_create_with_modifiers(struct gbm_device *gbm, uint32_t width, uint32_t height,
					    uint32_t format, const uint64_t *modifiers,
					    const unsigned count)
{
	return gbm_bo_create_with_modifiers2(gbm, width, height, format, modifiers, count, 0);
}

struct gbm_bo *gbm_bo_import(struct gbm_device *gbm, uint32_t type, void *buffer, uint32_t flags)
{
	struct gbm_import_fd_data *one = buffer;
	struct gbm_import_fd_modifier_data *many = buffer;
	int fd;
	uint32_t width, height, format, resource;
	(void)flags;
	if (type == GBM_BO_IMPORT_FD) {
		fd = one->fd, width = one->width, height = one->height, format = one->format;
	} else if (type == GBM_BO_IMPORT_FD_MODIFIER && many->num_fds == 1) {
		fd = many->fds[0], width = many->width, height = many->height, format = many->format;
	} else {
		errno = EINVAL;
		return NULL;
	}
	uint32_t handle = gl_drm_import(gbm->fd, fd, &resource);
	if (!handle)
		return NULL;
	struct gbm_bo *bo = calloc(1, sizeof(*bo));
	*bo = (struct gbm_bo){ .gbm = gbm, .width = width, .height = height, .format = format,
			       .handle = handle };
	return bo;
}

void gbm_bo_destroy(struct gbm_bo *bo)
{
	if (bo->destroy_user_data)
		bo->destroy_user_data(bo, bo->user_data);
	gl_drm_close(bo->gbm->fd, bo->handle);
	free(bo);
}

char *gbm_format_get_name(uint32_t format, struct gbm_format_name_desc *desc)
{
	memcpy(desc->name, &format, 4);
	desc->name[4] = 0;
	return desc->name;
}

uint32_t gbm_bo_get_width(struct gbm_bo *bo) { return bo->width; }
uint32_t gbm_bo_get_height(struct gbm_bo *bo) { return bo->height; }
uint32_t gbm_bo_get_stride(struct gbm_bo *bo) { return bo->width * 4; }
uint32_t gbm_bo_get_stride_for_plane(struct gbm_bo *bo, int plane) { (void)plane; return bo->width * 4; }
uint32_t gbm_bo_get_format(struct gbm_bo *bo) { return bo->format; }
uint32_t gbm_bo_get_bpp(struct gbm_bo *bo) { (void)bo; return 32; }
uint32_t gbm_bo_get_offset(struct gbm_bo *bo, int plane) { (void)bo, (void)plane; return 0; }
struct gbm_device *gbm_bo_get_device(struct gbm_bo *bo) { return bo->gbm; }
union gbm_bo_handle gbm_bo_get_handle(struct gbm_bo *bo) { return (union gbm_bo_handle){ .u32 = bo->handle }; }
union gbm_bo_handle gbm_bo_get_handle_for_plane(struct gbm_bo *bo, int plane) { (void)plane; return gbm_bo_get_handle(bo); }
int gbm_bo_get_fd(struct gbm_bo *bo) { return gl_drm_export(bo->gbm->fd, bo->handle); }
int gbm_bo_get_fd_for_plane(struct gbm_bo *bo, int plane) { (void)plane; return gbm_bo_get_fd(bo); }
uint64_t gbm_bo_get_modifier(struct gbm_bo *bo) { (void)bo; return DRM_FORMAT_MOD_LINEAR; }
int gbm_bo_get_plane_count(struct gbm_bo *bo) { (void)bo; return 1; }
void *gbm_bo_get_user_data(struct gbm_bo *bo) { return bo->user_data; }

void gbm_bo_set_user_data(struct gbm_bo *bo, void *data, void (*destroy)(struct gbm_bo *, void *))
{
	bo->user_data = data;
	bo->destroy_user_data = destroy;
}

int gbm_bo_write(struct gbm_bo *bo, const void *data, size_t size)
{
	(void)bo, (void)data, (void)size;
	errno = ENOSYS;
	return -1;
}

void *gbm_bo_map(struct gbm_bo *bo, uint32_t x, uint32_t y, uint32_t width, uint32_t height,
		 uint32_t flags, uint32_t *stride, void **data)
{
	(void)bo, (void)x, (void)y, (void)width, (void)height, (void)flags, (void)stride, (void)data;
	errno = ENOSYS;
	return NULL;
}

void gbm_bo_unmap(struct gbm_bo *bo, void *data) { (void)bo, (void)data; }

/* Surfaces: buffers that eglSwapBuffers() fills in turn. */

static uint32_t next_buffer(struct gl_window *base, int fd, int interval)
{
	struct gbm_surface *surface = (struct gbm_surface *)base;
	(void)interval;
	int i = 0;
	while (i < GBM_BUFFERS && (surface->locked[i] || i == surface->front))
		i++;
	if (i == GBM_BUFFERS)
		return 0;
	if (!surface->buffers[i]) {
		struct gbm_bo *bo = gbm_bo_create(surface->gbm, base->width, base->height,
						  surface->format, surface->flags);
		if (!bo)
			return 0;
		int dmabuf = gbm_bo_get_fd(bo);
		surface->imported[i] = gl_drm_import(fd, dmabuf, &surface->resources[i]);
		close(dmabuf);
		surface->imported_fd = fd;
		surface->buffers[i] = bo;
	}
	surface->front = i;
	return surface->imported[i] ? surface->resources[i] : 0;
}

struct gbm_surface *gbm_surface_create(struct gbm_device *gbm, uint32_t width, uint32_t height,
				       uint32_t format, uint32_t flags)
{
	if (!gbm_device_is_format_supported(gbm, format, flags)) {
		errno = EINVAL;
		return NULL;
	}
	struct gbm_surface *surface = calloc(1, sizeof(*surface));
	*surface = (struct gbm_surface){ .base = { width, height, next_buffer, NULL }, .gbm = gbm,
					 .format = format, .flags = flags, .front = -1 };
	return surface;
}

struct gbm_surface *gbm_surface_create_with_modifiers2(struct gbm_device *gbm, uint32_t width,
						       uint32_t height, uint32_t format,
						       const uint64_t *modifiers,
						       const unsigned count, uint32_t flags)
{
	(void)modifiers, (void)count;
	return gbm_surface_create(gbm, width, height, format, flags);
}

struct gbm_surface *gbm_surface_create_with_modifiers(struct gbm_device *gbm, uint32_t width,
						      uint32_t height, uint32_t format,
						      const uint64_t *modifiers, const unsigned count)
{
	return gbm_surface_create_with_modifiers2(gbm, width, height, format, modifiers, count, 0);
}

int gbm_surface_has_free_buffers(struct gbm_surface *surface)
{
	for (int i = 0; i < GBM_BUFFERS; i++)
		if (!surface->locked[i] && i != surface->front)
			return 1;
	return 0;
}

struct gbm_bo *gbm_surface_lock_front_buffer(struct gbm_surface *surface)
{
	if (surface->front < 0)
		return NULL;
	struct gbm_bo *bo = surface->buffers[surface->front];
	surface->locked[surface->front] = true;
	surface->front = -1;
	return bo;
}

void gbm_surface_release_buffer(struct gbm_surface *surface, struct gbm_bo *bo)
{
	for (int i = 0; i < GBM_BUFFERS; i++)
		if (surface->buffers[i] == bo)
			surface->locked[i] = false;
}

void gbm_surface_destroy(struct gbm_surface *surface)
{
	for (int i = 0; i < GBM_BUFFERS; i++) {
		if (surface->imported[i])
			gl_drm_close(surface->imported_fd, surface->imported[i]);
		if (surface->buffers[i])
			gbm_bo_destroy(surface->buffers[i]);
	}
	free(surface);
}
