// SPDX-License-Identifier: MIT
#define _GNU_SOURCE
#include "http.h"
#include <arpa/inet.h>
#include <err.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <strings.h>
#include <lowland/view.h>
#include <picohttpparser.h>

struct listener http_listen(void)
{
	signal(SIGPIPE, SIG_IGN);
	int fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
	struct sockaddr_in addr = { .sin_family = AF_INET, .sin_addr.s_addr = htonl(APP_LISTEN) };
	socklen_t n = sizeof(addr);
	if (fd < 0 || bind(fd, (void *)&addr, n) || listen(fd, 4) ||
	    getsockname(fd, (void *)&addr, &n)) err(1, "listen");
	http_defer(fd);
	return (struct listener){fd, ntohs(addr.sin_port)};
}

int http_present(struct listener server, const char *fragment, const char *name)
{
	char url[8192];
	size_t pos = snprintf(url, sizeof(url), "http://localhost:%u/%s", server.port, fragment);
	// The final value is a fragment parameter, even if it contains # or ?.
	if (pos >= sizeof(url) || strlen(name) > (sizeof(url) - pos - 1) / 3)
		errx(1, "View URL too long");
	for (; *name; name++) pos += sprintf(url + pos, "%%%02X", (unsigned char)*name);
	int view = view_open(url, NULL);
	if (view < 0) err(1, "open view");
	return view;
}

int http_accept(struct listener server, int view)
{
	struct pollfd fds[] = {{view, POLLIN}, {server.fd, POLLIN}};
	for (;;) {
		if (poll(fds, 2, -1) < 0) {
			if (errno == EINTR) continue;
			err(1, "poll");
		}
		if (fds[0].revents) return -1;
		int fd = accept4(server.fd, NULL, NULL, SOCK_CLOEXEC);
		if (fd < 0 && errno == EINTR) continue;
		if (fd < 0) err(1, "accept");
		struct timeval timeout = { .tv_sec = 5 };
		setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
		setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
		return fd;
	}
}

int http_write(int fd, const void *bytes, size_t size)
{
	const char *p = bytes;
	while (size) {
		ssize_t n = write(fd, p, size);
		if (n < 0 && errno == EINTR) continue;
		if (n <= 0) return -1;
		p += n;
		size -= n;
	}
	return 0;
}

void http_reply(int fd, const char *status, const char *type, const void *bytes, size_t size)
{
	dprintf(fd, "HTTP/1.1 %s\r\nContent-Type: %s\r\nCache-Control: no-store\r\n"
		"Connection: close\r\nContent-Length: %zu\r\n\r\n", status, type, size);
	http_write(fd, bytes, size);
}

void http_text(int fd, const char *status, const char *text)
{
	http_reply(fd, status, "text/plain; charset=utf-8", text, strlen(text));
}

// Preserve the bytes already read past the headers. Only the finite bodies
// sent by these apps are supported. Streamed input goes the other way.
int http_request(int fd, struct request *req, size_t limit)
{
	char buf[8192];
	size_t used = 0, m, p, count;
	const char *method, *path;
	struct phr_header headers[48];
	int minor, end;
	do {
		ssize_t n = read(fd, buf + used, sizeof(buf) - used);
		if (n <= 0) return -1;
		count = sizeof(headers) / sizeof(*headers);
		end = phr_parse_request(buf, used + n, &method, &m, &path, &p, &minor,
			headers, &count, used);
		used += n;
	} while (end == -2 && used < sizeof(buf));
	if (end < 0 || m >= sizeof(req->method) || p >= sizeof(req->path)) goto bad;
	memcpy(req->method, method, m);
	req->method[m] = 0;
	memcpy(req->path, path, p);
	req->path[p] = 0;
	size_t size = 0;
	int have_length = 0;
	for (size_t i = 0; i < count; i++) {
		struct phr_header h = headers[i];
		if (http_foreign(h.name, h.name_len, h.value, h.value_len)) goto bad;
		if (h.name_len == 17 && !strncasecmp(h.name, "Transfer-Encoding", 17)) goto bad;
		if (h.name_len != 14 || strncasecmp(h.name, "Content-Length", 14)) continue;
		if (have_length || !h.value_len) goto bad;
		have_length = 1;
		for (size_t j = 0; j < h.value_len; j++) {
			unsigned digit = h.value[j] - '0';
			if (digit > 9) goto bad;
			size = size * 10 + digit;
			if (size > limit) {
				http_text(fd, "413 Content Too Large", "Request too large");
				return -1;
			}
		}
	}
	if (!have_length && (!strcmp(req->method, "PUT") || !strcmp(req->method, "POST"))) goto bad;
	size_t prefix = used - end;
	if (prefix > size) goto bad;
	char *body = malloc(size + 1);
	if (!body) err(1, "request");
	memcpy(body, buf + end, prefix);
	while (prefix < size) {
		ssize_t n = read(fd, body + prefix, size - prefix);
		if (n < 0 && errno == EINTR) continue;
		if (n <= 0) {
			free(body);
			return -1;
		}
		prefix += n;
	}
	body[size] = 0;
	req->body = body;
	req->size = size;
	return 0;
bad:
	http_text(fd, "400 Bad Request", "Invalid request");
	return -1;
}

// A quiet pipe can stay open indefinitely. Closing the view must still
// release the reader and let the producer receive SIGPIPE.
void http_stream(int fd, int view, int input)
{
	char buf[32768];
	struct pollfd fds[] = {{view, POLLIN}, {input, POLLIN}};
	while (poll(fds, 2, -1) > 0 && !fds[0].revents) {
		ssize_t n = read(input, buf, sizeof(buf));
		if (n < 0) err(1, "read");
		if (!n || http_write(fd, buf, n)) break;
	}
}

void http_file(int fd, int view, const char *path, const char *type)
{
	int file = open(path, O_RDONLY);
	if (file < 0) {
		http_text(fd, "404 Not Found", "Resource unavailable");
		return;
	}
	dprintf(fd, "HTTP/1.1 200 OK\r\nContent-Type: %s\r\nCache-Control: no-store\r\n"
		"Connection: close\r\n\r\n", type);
	http_stream(fd, view, file);
	close(file);
}
