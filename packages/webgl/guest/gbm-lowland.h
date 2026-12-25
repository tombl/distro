/* SPDX-License-Identifier: MIT */
#pragma once
#include <gbm.h>
#include "gl.h"

#define GBM_BUFFERS 4

struct gbm_device {
	int fd;
};

struct gbm_bo {
	struct gbm_device *gbm;
	uint32_t width, height, format, handle;
	void *user_data;
	void (*destroy_user_data)(struct gbm_bo *, void *);
};

struct gbm_surface {
	struct gbm_device *gbm;
	uint32_t width, height, format, flags;
	struct gbm_bo *buffers[GBM_BUFFERS];
	bool locked[GBM_BUFFERS];
	int front;
	/* The same buffers in the drawing context's device file. */
	int imported_fd;
	uint32_t imported[GBM_BUFFERS], resources[GBM_BUFFERS];
	/* For eglSwapBuffers(): the next buffer's resource, usable from `fd`. A
	 * pointer, so that libEGL does not need libgbm. */
	uint32_t (*next)(struct gbm_surface *surface, int fd);
};
