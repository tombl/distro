// SPDX-License-Identifier: MIT
#define _GNU_SOURCE
#include "http.h"
#include <err.h>
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

// The shell engine owns every guardrail. This program only starts it,
// keeps its output and reports how it ended.
static const char engine[] = "/sbin/install-lowland";
static const char log_path[] = "/run/lowland-installer.log";
extern char **environ;

static pid_t job = -1;
static int job_status = -1; // -1 before any install in this session

static void reap(void)
{
	int status;
	if (job > 0 && waitpid(job, &status, WNOHANG) == job) {
		job = -1;
		job_status = WIFEXITED(status) ? WEXITSTATUS(status) : 128;
	}
}

// Ask the engine for ready, retry, running, installed, booted or unavailable.
static void check(char *state, size_t size)
{
	snprintf(state, size, "unavailable");
	int pipes[2];
	if (pipe2(pipes, O_CLOEXEC)) return;
	posix_spawn_file_actions_t actions;
	posix_spawn_file_actions_init(&actions);
	posix_spawn_file_actions_adddup2(&actions, pipes[1], 1);
	char *argv[] = {(char *)engine, "--check", NULL};
	pid_t pid;
	int failed = posix_spawn(&pid, engine, &actions, NULL, argv, environ);
	posix_spawn_file_actions_destroy(&actions);
	close(pipes[1]);
	if (!failed) {
		size_t used = 0;
		ssize_t n;
		while (used < size - 1 && (n = read(pipes[0], state + used, size - 1 - used)) != 0) {
			if (n < 0 && errno == EINTR) continue;
			if (n < 0) break;
			used += n;
		}
		state[used] = 0;
		state[strcspn(state, "\n")] = 0;
		while (waitpid(pid, NULL, 0) < 0 && errno == EINTR) {}
		if (!used) snprintf(state, size, "unavailable");
	}
	close(pipes[0]);
}

// Only the page outside the guest can see the browser's storage. Its answer
// can wait for a person, so the child writes it to the connection itself.
static void ask(int fd, const char *path)
{
	static const char *paths[] = {"/disk/room", "/disk/keep", "/disk/app"};
	static pid_t child = -1;
	size_t i = 0;
	while (i < 3 && strcmp(path, paths[i])) i++;
	if (i == 3) return http_text(fd, "404 Not Found", "Not found");
	if (child > 0 && waitpid(child, NULL, WNOHANG) == child) child = -1;
	char url[64];
	snprintf(url, sizeof(url), "http://disk.lowland.invalid%s", path + strlen("/disk"));
	char *argv[] = {"wget", "-Y", "off", "-qO-", "--post-data=", url, NULL};
	dprintf(fd, "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\n"
		"Cache-Control: no-store\r\nConnection: close\r\n\r\n");
	posix_spawn_file_actions_t actions;
	posix_spawn_file_actions_init(&actions);
	posix_spawn_file_actions_adddup2(&actions, fd, 1);
	posix_spawnp(&child, "wget", &actions, NULL, argv, environ);
	posix_spawn_file_actions_destroy(&actions);
}

static int start(const char *body)
{
	char size[16];
	char *argv[4] = {(char *)engine, NULL, NULL, NULL};
	if (!strcmp(body, "retry")) {
		argv[1] = "--retry";
	} else {
		// Whole MiB only. The engine enforces the minimum and the disk the maximum.
		size_t n = strlen(body);
		if (!n || n > 7 || strspn(body, "0123456789") != n) return -1;
		snprintf(size, sizeof(size), "%sM", body);
		argv[1] = "--size";
		argv[2] = size;
	}
	int log = open(log_path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
	if (log < 0) return -2;
	posix_spawn_file_actions_t actions;
	posix_spawn_file_actions_init(&actions);
	posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0);
	posix_spawn_file_actions_adddup2(&actions, log, 1);
	posix_spawn_file_actions_adddup2(&actions, log, 2);
	int failed = posix_spawn(&job, engine, &actions, NULL, argv, environ);
	posix_spawn_file_actions_destroy(&actions);
	close(log);
	if (failed) {
		job = -1;
		return -2;
	}
	job_status = -1;
	return 0;
}

// First line: engine state. Second: this session's job. Then the log.
static void status(int fd)
{
	reap();
	char state[64];
	check(state, sizeof(state));
	char *text = NULL;
	size_t length = 0;
	FILE *out = open_memstream(&text, &length);
	if (!out) err(1, "installer");
	fprintf(out, "%s\n", state);
	if (job > 0) fprintf(out, "running\n");
	else if (job_status < 0) fprintf(out, "idle\n");
	else fprintf(out, "%d\n", job_status);
	FILE *log = fopen(log_path, "r");
	if (log) {
		char buf[4096];
		size_t n;
		while ((n = fread(buf, 1, sizeof(buf), log))) fwrite(buf, 1, n, out);
		fclose(log);
	}
	fclose(out);
	http_reply(fd, "200 OK", "text/plain; charset=utf-8", text, length);
	free(text);
}

static void handle(int fd, int view, struct request *req)
{
	int get = !strcmp(req->method, "GET");
	int post = !strcmp(req->method, "POST");
	if (get && !strcmp(req->path, "/")) {
		http_file(fd, view, "/usr/share/installer/index.html", "text/html; charset=utf-8");
	} else if (get && !strcmp(req->path, "/status")) {
		status(fd);
	} else if (post && !strcmp(req->path, "/install")) {
		reap();
		int result = job > 0 ? -3 : start(req->body);
		if (result == -3) http_text(fd, "409 Conflict", "An installation is already running");
		else if (result == -1) http_text(fd, "400 Bad Request", "Enter a whole number of MiB");
		else if (result) http_text(fd, "500 Internal Server Error", "Cannot start install-lowland");
		else http_text(fd, "202 Accepted", "Installing");
	} else if (post && !strncmp(req->path, "/disk/", 6)) {
		ask(fd, req->path);
	} else if (post && !strcmp(req->path, "/restart")) {
		// Only into a completed install, and only when the person asks.
		char state[64];
		char *argv[] = {"reboot", NULL};
		pid_t pid;
		reap();
		check(state, sizeof(state));
		if (job > 0 || strcmp(state, "installed"))
			http_text(fd, "409 Conflict", "Nothing to restart into yet");
		else if (posix_spawnp(&pid, "reboot", NULL, NULL, argv, environ))
			http_text(fd, "500 Internal Server Error", "Cannot restart");
		else http_text(fd, "202 Accepted", "Restarting");
	} else {
		http_text(fd, "404 Not Found", "Not found");
	}
}

int main(void)
{
	struct listener server = http_listen();
	int view = http_present(server, "", "");
	int fd;
	while ((fd = http_accept(server, view)) >= 0) {
		struct request req;
		if (!http_request(fd, &req, 64)) {
			handle(fd, view, &req);
			free(req.body);
		}
		close(fd);
	}
	// Closing the window leaves a running install to finish. The engine's
	// lock and --check report it when the installer opens again.
	return 0;
}
