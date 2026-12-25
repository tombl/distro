// SPDX-License-Identifier: MIT
#define _GNU_SOURCE
#define OPENSSL_SUPPRESS_DEPRECATED
#include <arpa/inet.h>
#include <err.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <sys/syscall.h>
#include <unistd.h>
#include "http.h"
#include <lowland/view.h>
#include <openssl/sha.h>
#include <openssl/evp.h>
#include <picohttpparser.h>
#include <wslay/wslay.h>

// One terminal process serves one document and one upgraded connection.
static int write_all(int fd, const char *buf, size_t len)
{
	while (len) {
		ssize_t n = send(fd, buf, len, MSG_NOSIGNAL);
		if (n < 0 && errno == EINTR) continue;
		if (n <= 0) return -1;
		buf += n;
		len -= n;
	}
	return 0;
}

static void document(int fd)
{
	int file = open(APP_SHARE "/terminal/index.html", O_RDONLY);
	if (file < 0) err(1, "terminal document");
	char block[32768];
	ssize_t n;
	int len = snprintf(block, sizeof(block),
		"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n"
		"Cache-Control: no-store\r\nConnection: close\r\n\r\n");
	if (write_all(fd, block, len) == 0)
		while ((n = read(file, block, sizeof(block))) > 0)
			if (write_all(fd, block, n)) break;
	close(file);
}

static int upgrade(int fd)
{
	char buf[8192];
	size_t used = 0, method_len, path_len, count;
	const char *method, *path;
	struct phr_header headers[48];
	int minor, result;
	do {
		ssize_t n = recv(fd, buf + used, sizeof(buf) - used, 0);
		if (n <= 0) return 0;
		count = sizeof(headers) / sizeof(*headers);
		result = phr_parse_request(buf, used + n, &method, &method_len,
			&path, &path_len, &minor, headers, &count, used);
		used += n;
	} while (result == -2 && used < sizeof(buf));
	if (result < 0 || method_len != 3 || memcmp(method, "GET", 3)) return 0;
	int root = path_len == 1 && *path == '/';
	if (!root && (path_len != 4 || memcmp(path, "/pty", 4))) return 0;

	const char *key = NULL, *host = NULL, *origin = NULL;
	int websocket = 0, version = 0;
	for (size_t i = 0; i < count; i++) {
		struct phr_header h = headers[i];
		if (!h.name || http_foreign(h.name, h.name_len, h.value, h.value_len)) return 0;
		buf[h.name - buf + h.name_len] = 0;
		buf[h.value - buf + h.value_len] = 0;
		if (!strcasecmp(h.name, "Host")) host = h.value;
		if (!strcasecmp(h.name, "Origin")) origin = h.value;
		if (!strcasecmp(h.name, "Upgrade")) websocket = !strcasecmp(h.value, "websocket");
		if (!strcasecmp(h.name, "Sec-WebSocket-Version")) version = !strcmp(h.value, "13");
		if (!strcasecmp(h.name, "Sec-WebSocket-Key")) key = h.value;
	}
	if (root) {
		document(fd);
		return 0;
	}
	if (!websocket || !version || !key || strlen(key) != 24 || !origin || !host)
		return 0;
	if (strncmp(origin, "http://", 7) && strncmp(origin, "https://", 8)) return 0;
	if (strcasecmp(strstr(origin, "://") + 3, host)) return 0;

	char challenge[64], response[256];
	unsigned char digest[SHA_DIGEST_LENGTH], accept[29];
	int size = snprintf(challenge, sizeof(challenge), "%s258EAFA5-E914-47DA-95CA-C5AB0DC85B11", key);
	SHA_CTX sha;
	SHA1_Init(&sha);
	SHA1_Update(&sha, challenge, size);
	SHA1_Final(digest, &sha);
	EVP_EncodeBlock(accept, digest, sizeof(digest));
	size = snprintf(response, sizeof(response),
		"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
		"Connection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", accept);
	return write_all(fd, response, size) == 0;
}

static int present(int *socket_fd)
{
	int server = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
	struct sockaddr_in addr = { .sin_family = AF_INET, .sin_addr.s_addr = htonl(APP_LISTEN) };
	socklen_t len = sizeof(addr);
	if (server < 0 || bind(server, (void *)&addr, len) || listen(server, 4) ||
	    getsockname(server, (void *)&addr, &len)) err(1, "listen");
	http_defer(server);
	char url[64];
	snprintf(url, sizeof(url), "http://localhost:%u/", ntohs(addr.sin_port));
	int view = view_open(url, NULL);
	if (view < 0) err(1, "open terminal");
	struct pollfd fds[] = {{view, POLLIN}, {server, POLLIN}};
	while (poll(fds, 2, -1) > 0 && !fds[0].revents) {
		int fd = accept4(server, NULL, NULL, SOCK_CLOEXEC);
		if (fd < 0) err(1, "accept");
		struct timeval timeout = { .tv_sec = 5 };
		setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
		setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
		if (upgrade(fd)) {
			close(server);
			if (fcntl(fd, F_SETFL, O_NONBLOCK)) err(1, "nonblocking");
			*socket_fd = fd;
			return view;
		}
		close(fd);
	}
	exit(0);
}

struct terminal {
	int fd, master, pidfd;
	pid_t child;
	char **argv;
	size_t outstanding;
	// Text the program hasn't read yet, such as a long paste.
	unsigned char *input;
	size_t start, end;
};

enum { INPUT_MAX = 16 * 1024 * 1024 };

static void check(int error)
{
	if (error) errx(1, "spawn: %s", strerror(error));
}

// Report the directory as a URL for the window title, then a quiet cyan path.
#define PROMPT "\\[\\e]7;file://localhost${PWD//%/%25}\\a\\e[36m\\]\\w\\[\\e[39m\\] \\$ "

static void spawn(struct terminal *t, const char *display)
{
	if (setenv("LOWLAND_DISPLAY", display, 1) || setenv("TERM", "xterm-256color", 1)
	    || setenv("HOME", "/root", 0)
	    || setenv("PS1", PROMPT, 1)) err(1, "environment");
	posix_spawnattr_t attr;
	posix_spawn_file_actions_t actions;
	check(posix_spawnattr_init(&attr));
	check(posix_spawn_file_actions_init(&actions));
	// Opening the slave after setsid gives the new shell a controlling tty.
	// A CGI launcher backgrounds us. Its ignored signals must not leak into jobs.
	sigset_t defaults, mask;
	sigfillset(&defaults);
	sigemptyset(&mask);
	check(posix_spawnattr_setsigdefault(&attr, &defaults));
	check(posix_spawnattr_setsigmask(&attr, &mask));
	check(posix_spawnattr_setflags(&attr,
		POSIX_SPAWN_SETSID | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK));
	check(posix_spawn_file_actions_addopen(&actions, 0, ptsname(t->master), O_RDWR, 0));
	check(posix_spawn_file_actions_adddup2(&actions, 0, 1));
	check(posix_spawn_file_actions_adddup2(&actions, 0, 2));
	check(posix_spawnp(&t->child, t->argv[0], &actions, &attr, t->argv, environ));
	// Background jobs can keep the slave open after the shell exits.
	t->pidfd = syscall(SYS_pidfd_open, t->child, 0);
	if (t->pidfd < 0) err(1, "pidfd_open");
	posix_spawn_file_actions_destroy(&actions);
	posix_spawnattr_destroy(&attr);
}

static ssize_t io_result(wslay_event_context_ptr ctx, ssize_t n)
{
	if (n > 0) return n;
	wslay_event_set_error(ctx, n < 0 && (errno == EAGAIN || errno == EINTR)
		? WSLAY_ERR_WOULDBLOCK : WSLAY_ERR_CALLBACK_FAILURE);
	return -1;
}

static ssize_t receive(wslay_event_context_ptr ctx, uint8_t *buf, size_t len, int flags, void *data)
{
	struct terminal *t = data;
	return io_result(ctx, recv(t->fd, buf, len, 0));
}

static ssize_t transmit(wslay_event_context_ptr ctx, const uint8_t *buf, size_t len, int flags, void *data)
{
	struct terminal *t = data;
	return io_result(ctx, send(t->fd, buf, len, MSG_NOSIGNAL));
}

static void message(wslay_event_context_ptr ctx,
	const struct wslay_event_on_msg_recv_arg *msg, void *data)
{
	struct terminal *t = data;
	if (msg->opcode == WSLAY_BINARY_FRAME) {
		if (!msg->msg_length) return;
		size_t pending = t->end - t->start;
		unsigned char *input = NULL;
		if (msg->msg_length <= INPUT_MAX - pending) input = malloc(pending + msg->msg_length);
		if (!input) {
			wslay_event_queue_close(ctx, 1009, NULL, 0);
			return;
		}
		if (pending) memcpy(input, t->input + t->start, pending);
		memcpy(input + pending, msg->msg, msg->msg_length);
		free(t->input);
		t->input = input;
		t->start = 0;
		t->end = pending + msg->msg_length;
		return;
	}
	if (msg->opcode != WSLAY_TEXT_FRAME) return;
	char line[192];
	unsigned rows, cols, ack;
	if (!msg->msg_length || msg->msg_length >= sizeof(line)) goto invalid;
	memcpy(line, msg->msg, msg->msg_length);
	line[msg->msg_length] = 0;
	if (sscanf(line, "ack %u", &ack) == 1 && ack <= t->outstanding) {
		t->outstanding -= ack;
		return;
	}
	int end = 0;
	union view_address parsed;
	if (sscanf(line, "size %u %u %n", &rows, &cols, &end) != 2
	    || !rows || !cols || rows > 65535 || cols > 65535) goto invalid;
	const char *display = line + end;
	if (t->child ? *display : !view_address(display, &parsed)) goto invalid;
	struct winsize size = { .ws_row = rows, .ws_col = cols };
	if (ioctl(t->master, TIOCSWINSZ, &size)) err(1, "resize");
	if (!t->child) spawn(t, display);
	return;
invalid:
	wslay_event_queue_close(ctx, 1002, NULL, 0);
}

static void relay(struct terminal *t, int view, wslay_event_context_ptr ws)
{
	unsigned char block[16384];
	int eof = 0;
	for (;;) {
		// A TCP write only reaches the bridge. Bound output until xterm parses it.
		int output = t->child && !eof && t->outstanding < 128 * 1024;
		struct pollfd fds[] = {
			{view, POLLIN},
			{t->fd, (wslay_event_want_read(ws) ? POLLIN : 0) |
				(wslay_event_want_write(ws) ? POLLOUT : 0)},
			{output || t->input ? t->master : -1,
				(output ? POLLIN : 0) | (t->input ? POLLOUT : 0)},
			{output ? t->pidfd : -1, POLLIN},
		};
		if (poll(fds, 4, -1) < 0) {
			if (errno == EINTR) continue;
			err(1, "poll");
		}
		if (fds[0].revents || (fds[1].revents & (POLLHUP | POLLERR))) return;
		if ((fds[1].revents & POLLIN) && wslay_event_recv(ws)) return;
		if (fds[2].revents & POLLOUT && t->input) {
			ssize_t n = write(t->master, t->input + t->start, t->end - t->start);
			if (n > 0 && (t->start += n) == t->end) {
				free(t->input);
				t->input = NULL;
				t->start = t->end = 0;
			} else if (n < 0 && errno != EAGAIN && errno != EINTR) return;
		}
		if (output && (fds[3].revents || (fds[2].revents & (POLLIN | POLLHUP | POLLERR)))) {
			ssize_t n = read(t->master, block, sizeof(block));
			if (n > 0) {
				struct wslay_event_msg msg = {WSLAY_BINARY_FRAME, block, n};
				if (wslay_event_queue_msg(ws, &msg)) return;
				t->outstanding += n;
			} else if (!n || errno == EIO || (errno == EAGAIN && fds[3].revents)) eof = 1;
			else if (errno != EAGAIN && errno != EINTR) return;
		}
		if (eof && !t->outstanding && !wslay_event_get_close_sent(ws))
			wslay_event_queue_close(ws, 1000, NULL, 0);
		if (wslay_event_want_write(ws) && wslay_event_send(ws)) return;
		if (wslay_event_get_close_sent(ws)) return;
	}
}

int main(int argc, char **argv)
{
	char *shell[] = {"/bin/sh", "-il", NULL};
	struct terminal t = { .argv = argc > 1 ? argv + 1 : shell };
	int view = present(&t.fd);
	t.master = posix_openpt(O_RDWR | O_NOCTTY | O_CLOEXEC | O_NONBLOCK);
	if (t.master < 0 || grantpt(t.master) || unlockpt(t.master)) err(1, "open PTY");
	struct wslay_event_callbacks callbacks = {
		.recv_callback = receive, .send_callback = transmit, .on_msg_recv_callback = message,
	};
	wslay_event_context_ptr ws;
	if (wslay_event_context_server_init(&ws, &callbacks, &t)) errx(1, "WebSocket init");
	wslay_event_config_set_max_recv_msg_length(ws, INPUT_MAX);
	relay(&t, view, ws);
	wslay_event_context_free(ws);
	close(t.fd);
	close(t.master);
	close(view);
	int status;
	if (!t.child) return 0;
	close(t.pidfd);
	if (waitpid(t.child, &status, 0) < 0) err(1, "waitpid");
	return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
}
