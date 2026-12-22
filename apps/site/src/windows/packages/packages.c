// SPDX-License-Identifier: MIT
// apk does all the work, and the page reads its JSON. This only starts it.
#define _GNU_SOURCE
#include "http.h"
#include <err.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

// Nothing else reaches apk, so no name can be read as an option, a file or a
// version constraint.
static int valid(const char *name)
{
	size_t n = strspn(name, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._+-");
	return n && n < 128 && !name[n] && name[0] != '-' && name[0] != '.';
}

// Errors join the output only for a reader that expects them, never in JSON.
static pid_t start(char *const argv[], int *out, int errors)
{
	int fds[2];
	if (pipe2(fds, O_CLOEXEC)) return -1;
	posix_spawn_file_actions_t actions;
	posix_spawn_file_actions_init(&actions);
	posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0);
	posix_spawn_file_actions_adddup2(&actions, fds[1], 1);
	if (errors) posix_spawn_file_actions_adddup2(&actions, fds[1], 2);
	else posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0);
	pid_t pid;
	int error = posix_spawnp(&pid, argv[0], &actions, NULL, argv, environ);
	posix_spawn_file_actions_destroy(&actions);
	close(fds[1]);
	if (error) {
		close(fds[0]);
		errno = error;
		return -1;
	}
	*out = fds[0];
	return pid;
}

static int finish(pid_t pid)
{
	int status;
	while (waitpid(pid, &status, 0) < 0)
		if (errno != EINTR) return 1;
	return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}

// A page that has gone must not stop apk halfway through a change, so keep
// reading. The last line carries the exit status.
static void stream(int fd, char *const argv[], int errors)
{
	int out, gone = 0;
	pid_t pid = start(argv, &out, errors);
	if (pid < 0) {
		http_text(fd, "500 Internal Server Error", "Cannot start apk");
		return;
	}
	dprintf(fd, "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\n"
		"Cache-Control: no-store\r\nConnection: close\r\n\r\n");
	char buf[16384];
	ssize_t n;
	while ((n = read(out, buf, sizeof(buf))) > 0 || (n < 0 && errno == EINTR))
		if (n > 0 && !gone) gone = http_write(fd, buf, n);
	close(out);
	int status = finish(pid);
	if (!gone) dprintf(fd, "\nexit %d\n", status);
}

static void query(int fd, char *fields, char *filter, char *name)
{
	char *argv[] = {"apk", "--no-network", "query", "--format", "json", "--fields", fields, filter, name, NULL};
	stream(fd, argv, 0);
}

// One change at a time, on its own thread so the page can still look around.
struct change {
	int fd;
	char verb[8], name[128];
};
static pthread_t worker;
static int started;
static atomic_int busy;

static void *change(void *arg)
{
	struct change *c = arg;
	char *argv[] = {"apk", "--progress-fd", "1", c->verb, c->name[0] ? c->name : NULL, NULL};
	stream(c->fd, argv, 1);
	// The page may ask for the next change as soon as this one ends.
	atomic_store(&busy, 0);
	close(c->fd);
	free(c);
	return NULL;
}

static int is_verb(const char *verb, const char *name)
{
	if (!strcmp(verb, "update")) return !name[0];
	if (!strcmp(verb, "upgrade")) return !name[0] || valid(name);
	return (!strcmp(verb, "add") || !strcmp(verb, "del")) && valid(name);
}

// Returns whether a worker now owns the connection.
static int handle(int fd, int view, struct request *req)
{
	int get = !strcmp(req->method, "GET"), post = !strcmp(req->method, "POST");
	if (get && !strcmp(req->path, "/")) {
		http_file(fd, view, APP_SHARE "/packages/index.html", "text/html; charset=utf-8");
		return 0;
	}
	if (get && !strcmp(req->path, "/list")) {
		query(fd, "name,version,description,installed-size,status", "--all-matches", "*");
		return 0;
	}
	if (get && !strcmp(req->path, "/updates")) {
		query(fd, "name,version", "--upgradable", "*");
		return 0;
	}
	if (post && !strcmp(req->path, "/details") && valid(req->body)) {
		query(fd, "name,version,license,depends,reverse-depends,contents,status", "--all-matches", req->body);
		return 0;
	}
	if (post && !strcmp(req->path, "/open") && valid(req->body)) {
		char *argv[] = {"/bin/sh", "-c",
			". /usr/share/lowland/desktop.sh; desktop_entry \"$1\" || exit; "
			"cd; \"$program\" </dev/null >/dev/null 2>&1 &", "sh", req->body, NULL};
		stream(fd, argv, 0);
		return 0;
	}
	int plan = !strcmp(req->path, "/plan");
	if (post && (plan || !strcmp(req->path, "/change"))) {
		struct change *c = calloc(1, sizeof(*c));
		if (!c) err(1, "change");
		char *space = strchr(req->body, ' ');
		if (space) *space = 0;
		snprintf(c->verb, sizeof(c->verb), "%s", req->body);
		snprintf(c->name, sizeof(c->name), "%s", space ? space + 1 : "");
		if (is_verb(req->body, space ? space + 1 : "")) {
			if (plan) {
				char *argv[] = {"apk", "--no-network", "--simulate", c->verb, c->name[0] ? c->name : NULL, NULL};
				stream(fd, argv, 1);
				free(c);
				return 0;
			}
			if (atomic_exchange(&busy, 1)) {
				http_text(fd, "409 Conflict", "Another change is still running");
				free(c);
				return 0;
			}
			if (started) pthread_join(worker, NULL);
			c->fd = fd;
			if ((errno = pthread_create(&worker, NULL, change, c))) err(1, "change");
			started = 1;
			return 1;
		}
		free(c);
	}
	http_text(fd, "400 Bad Request", "Invalid request");
	return 0;
}

int main(int argc, char **argv)
{
	if (argc > 2 || (argc == 2 && !valid(argv[1]))) {
		fprintf(stderr, "usage: packages [name]\n");
		return 2;
	}
	struct listener server = http_listen();
	int view = argc == 2 ? http_present(server, "#", argv[1]) : http_present(server, "", "");
	int fd;
	while ((fd = http_accept(server, view)) >= 0) {
		struct request req;
		int taken = 0;
		if (!http_request(fd, &req, 256)) {
			taken = handle(fd, view, &req);
			free(req.body);
		}
		if (!taken) close(fd);
	}
	// Closing the pane lets a change in progress finish.
	if (started) pthread_join(worker, NULL);
	return 0;
}
