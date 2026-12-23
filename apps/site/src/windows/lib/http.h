// SPDX-License-Identifier: MIT
#ifndef LOWLAND_APP_HTTP_H
#define LOWLAND_APP_HTTP_H

#include <netinet/in.h>
#include <netinet/tcp.h>
#include <stddef.h>
#include <string.h>
#include <strings.h>

// A guest app answers its machine's whole network. A native build
// (scripts/native-build.ts) sets both, and answers only this computer.
#ifndef APP_SHARE
#define APP_SHARE "/usr/share"
#define APP_LISTEN INADDR_ANY
#endif

// Any site open in the developer's browser can send requests to localhost.
// Sec-Fetch-Site gives away those, and Host one that points its own name here.
static inline int http_foreign(const char *name, size_t n, const char *value, size_t size)
{
	if (APP_LISTEN != INADDR_LOOPBACK) return 0;
	if (n == 4 && !strncasecmp(name, "Host", 4))
		return size < 10 || strncasecmp(value, "localhost:", 10);
	return n == 14 && !strncasecmp(name, "Sec-Fetch-Site", 14) &&
		size == 10 && !memcmp(value, "cross-site", 10);
}

// A browser also opens spare connections that may stay idle. These servers
// handle one at a time, so only accept those that have sent a request.
static inline void http_defer(int server)
{
	int seconds = 30;
	if (APP_LISTEN == INADDR_LOOPBACK)
		setsockopt(server, IPPROTO_TCP, TCP_DEFER_ACCEPT, &seconds, sizeof(seconds));
}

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
