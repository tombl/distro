// SPDX-License-Identifier: MIT
#ifndef LOWLAND_APP_HTTP_H
#define LOWLAND_APP_HTTP_H

#include <stddef.h>

// Private helpers for the small guest programs. A listener and a display
// connection have independent lifetimes. Each HTTP connection serves one request.
struct listener {
	int fd;
	unsigned port;
};

struct request {
	char method[12];
	char path[1024];
	char *body;
	size_t size;
};

struct listener http_listen(void);
int http_present(struct listener server, const char *fragment, const char *name);
int http_accept(struct listener server, int view);
int http_request(int fd, struct request *request, size_t limit);
int http_write(int fd, const void *bytes, size_t size);
void http_reply(int fd, const char *status, const char *type, const void *bytes, size_t size);
void http_text(int fd, const char *status, const char *text);
void http_file(int fd, int view, const char *path, const char *type);
void http_stream(int fd, int view, int input);

#endif
