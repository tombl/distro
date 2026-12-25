/* SPDX-License-Identifier: MIT */
#pragma once
#include <stdint.h>

/* What libEGL needs from a native window. gbm_surface and wl_egl_window start
 * with this, so libEGL links with neither libgbm nor libwayland. */
struct gl_window {
	int width, height;
	/* Returns the host resource to draw the next frame into, usable from the
	 * context's device file `fd`, or 0. May wait for one to be free. */
	uint32_t (*next)(struct gl_window *, int fd, int interval);
	/* The commands that draw the frame were sent. */
	void (*swapped)(struct gl_window *);
};
