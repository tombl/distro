// SPDX-License-Identifier: MIT
#ifndef LOWLAND_VIEW_H
#define LOWLAND_VIEW_H

#include <errno.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <linux/vm_sockets.h>
#include <unistd.h>

union view_address {
	struct sockaddr any;
	struct sockaddr_vm vsock;
	struct sockaddr_un local;
};

// Parse "vsock:2:PORT", for the machine's host, or "unix:/DIRECTORY/display-N",
// for a display on the same kernel. Addresses can arrive from a web page. The
// fixed final name keeps one from reaching any other service's socket.
// Returns the address length, or 0 with errno set to EINVAL.
static inline socklen_t view_address(const char *display, union view_address *addr)
{
	const char *digits;
	size_t len;
	memset(addr, 0, sizeof(*addr));
	if (display && !strncmp(display, "vsock:2:", 8)) {
		digits = display + 8;
		len = strspn(digits, "0123456789");
		unsigned long port = strtoul(digits, NULL, 10);
		if (!len || len > 10 || digits[len] || !port || port >= VMADDR_PORT_ANY)
			goto invalid;
		addr->vsock.svm_family = AF_VSOCK;
		addr->vsock.svm_cid = VMADDR_CID_HOST;
		addr->vsock.svm_port = port;
		return sizeof(addr->vsock);
	}
	if (display && !strncmp(display, "unix:/", 6)) {
		const char *path = display + 5;
		const char *name = strrchr(path, '/');
		len = strspn(path, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/._-");
		if (path[len] || len >= sizeof(addr->local.sun_path) ||
		    strstr(path, "//") || strstr(path, "/.") || strncmp(name, "/display-", 9))
			goto invalid;
		digits = name + 9;
		if (!*digits || digits[strspn(digits, "0123456789")])
			goto invalid;
		addr->local.sun_family = AF_UNIX;
		memcpy(addr->local.sun_path, path, len + 1);
		return sizeof(addr->local);
	}
invalid:
	errno = EINVAL;
	return 0;
}

// The returned fd owns the view. Poll for EOF or close it to dismiss the view.
// Pass NULL for display to use the caller's inherited destination.
static inline int view_open(const char *url, const char *display)
{
	if (!display)
		display = getenv("LOWLAND_DISPLAY");
	union view_address addr;
	socklen_t size = view_address(display, &addr);
	if (!size || !url || !*url || strpbrk(url, "\r\n") || strlen(url) >= 8192) {
		errno = EINVAL;
		return -1;
	}
	int fd = socket(addr.any.sa_family, SOCK_STREAM | SOCK_CLOEXEC, 0);
	if (fd < 0)
		return -1;
	if (connect(fd, &addr.any, size) < 0)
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
