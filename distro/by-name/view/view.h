// SPDX-License-Identifier: MIT
#ifndef LOWLAND_VIEW_H
#define LOWLAND_VIEW_H

#include <errno.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <linux/vm_sockets.h>
#include <unistd.h>

// The returned fd owns the view. Poll for EOF or close it to dismiss the view.
// Pass NULL for display to use the caller's inherited destination.
static inline int view_open(const char *url, const char *display)
{
	if (!display)
		display = getenv("LOWLAND_DISPLAY");
	if (!display || strncmp(display, "vsock:2:", 8)) {
		errno = EINVAL;
		return -1;
	}
	const char *digits = display + 8;
	size_t len = strspn(digits, "0123456789");
	if (!len || len > 10 || digits[len] || !url || !*url ||
	    strpbrk(url, "\r\n") || strlen(url) >= 8192) {
		errno = EINVAL;
		return -1;
	}
	unsigned long port = strtoul(digits, NULL, 10);
	if (!port || port >= VMADDR_PORT_ANY) {
		errno = EINVAL;
		return -1;
	}
	struct sockaddr_vm addr = {
		.svm_family = AF_VSOCK, .svm_cid = VMADDR_CID_HOST, .svm_port = port,
	};
	int fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
	if (fd < 0)
		return -1;
	if (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) < 0)
		goto fail;
	const char *parts[] = { url, "\n" };
	for (int i = 0; i < 2; i++) {
		const char *p = parts[i];
		size_t left = strlen(p);
		while (left) {
			ssize_t n = send(fd, p, left, MSG_NOSIGNAL);
			if (n < 0 && errno == EINTR)
				continue;
			if (n <= 0) {
				if (!n)
					errno = EPIPE;
				goto fail;
			}
			p += n;
			left -= n;
		}
	}
	return fd;

fail: {
	int saved = errno;
	close(fd);
	errno = saved;
	return -1;
}
}

#endif
