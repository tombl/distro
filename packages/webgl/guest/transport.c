/* SPDX-License-Identifier: MIT */
/* Carries GL batches over vsock when there is no GPU device. */
#include <errno.h>
#include <linux/vm_sockets.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <sys/uio.h>
#include <unistd.h>
#include "gl.h"

#define GL_PORT 7070

struct vsock_transport {
	struct gl_transport base;
	int fd;
	bool frame_pending;
};

static int vsock_submit(struct gl_transport *base, const void *cmds, uint32_t len,
			uint32_t reply_len)
{
	struct vsock_transport *t = (struct vsock_transport *)base;
	uint32_t header[2] = { len, reply_len };
	struct iovec iov[2] = { { header, sizeof(header) }, { (void *)cmds, len } };
	struct msghdr msg = { .msg_iov = iov, .msg_iovlen = 2 };
	size_t left = sizeof(header) + len;
	while (left) {
		ssize_t n = sendmsg(t->fd, &msg, MSG_NOSIGNAL);
		if (n < 0 && errno == EINTR)
			continue;
		if (n <= 0)
			return -1;
		left -= n;
		for (int i = 0; i < 2; i++) {
			size_t part = (size_t)n < iov[i].iov_len ? (size_t)n : iov[i].iov_len;
			iov[i].iov_base = (char *)iov[i].iov_base + part;
			iov[i].iov_len -= part;
			n -= part;
		}
	}
	return 0;
}

static int read_exactly(struct vsock_transport *t, void *reply, uint32_t len)
{
	while (len) {
		ssize_t n = read(t->fd, reply, len);
		if (n < 0 && errno == EINTR)
			continue;
		if (n <= 0)
			return -1;
		reply = (char *)reply + n;
		len -= n;
	}
	return 0;
}

static int finish_frame(struct vsock_transport *t)
{
	char done[8];
	bool pending = t->frame_pending;
	t->frame_pending = false;
	return pending ? read_exactly(t, done, sizeof(done)) : 0;
}

static int vsock_receive(struct gl_transport *base, void *reply, uint32_t len)
{
	struct vsock_transport *t = (struct vsock_transport *)base;
	return finish_frame(t) || read_exactly(t, reply, len) ? -1 : 0;
}

static int vsock_frame(struct gl_transport *base, const void *cmds, uint32_t len)
{
	struct vsock_transport *t = (struct vsock_transport *)base;
	if (vsock_submit(base, cmds, len, 8) || finish_frame(t))
		return -1;
	t->frame_pending = true;
	return 0;
}

static void vsock_close(struct gl_transport *base)
{
	close(((struct vsock_transport *)base)->fd);
	free(base);
}

struct gl_transport *gl_transport_open(void)
{
	struct gl_transport *drm = getenv("GL_VSOCK") ? NULL : gl_drm_open();
	if (drm)
		return drm;
	struct sockaddr_vm address = {
		.svm_family = AF_VSOCK, .svm_cid = VMADDR_CID_HOST, .svm_port = GL_PORT,
	};
	int fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
	if (fd < 0)
		return NULL;
	if (connect(fd, (struct sockaddr *)&address, sizeof(address))) {
		close(fd);
		return NULL;
	}
	struct vsock_transport *t = malloc(sizeof(*t));
	*t = (struct vsock_transport){
		{ vsock_submit, vsock_receive, vsock_frame, NULL, vsock_close, -1 }, fd, false };
	return &t->base;
}
