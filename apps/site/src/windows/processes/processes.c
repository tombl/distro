// SPDX-License-Identifier: MIT
#define _GNU_SOURCE
#include "http.h"
#include <dirent.h>
#include <err.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>

struct task {
	int pid, parent;
	unsigned long long start, ticks;
	char name[256], state, command[4096];
};

// Keep the tab-separated response unambiguous, even for multiline arguments.
static void flatten(char *s)
{
	for (; *s; s++) if ((unsigned char)*s < 32) *s = ' ';
}

static int sample(int pid, struct task *t)
{
	char path[64], buf[4096];
	snprintf(path, sizeof(path), "/proc/%d/stat", pid);
	int fd = open(path, O_RDONLY);
	if (fd < 0) return -1;
	ssize_t n = read(fd, buf, sizeof(buf)-1);
	close(fd);
	if (n <= 0) return -1;
	buf[n] = 0;
	// comm may contain spaces, newlines and closing parentheses.
	char *begin = strchr(buf, '('), *end = strrchr(buf, ')');
	if (!begin || !end || end <= begin || end - begin > sizeof(t->name)) return -1;
	*end = 0;
	strcpy(t->name, begin + 1);
	flatten(t->name);
	t->pid = pid;
	unsigned long long user, system;
	// Columns 3, 4, 14, 15 and 22 of /proc/PID/stat.
	if (sscanf(end + 1, " %c %d %*s %*s %*s %*s %*s %*s %*s %*s %*s "
	           "%llu %llu %*s %*s %*s %*s %*s %*s %llu",
	           &t->state, &t->parent, &user, &system, &t->start) != 5) return -1;
	t->ticks = user + system;
	snprintf(path, sizeof(path), "/proc/%d/cmdline", pid);
	fd = open(path, O_RDONLY);
	n = 0;
	if (fd >= 0) {
		n = read(fd, t->command, sizeof(t->command)-1);
		close(fd);
		if (n < 0) n = 0;
	}
	while (n && !t->command[n-1]) n--;
	for (int i = 0; i < n; i++) if (!t->command[i]) t->command[i] = ' ';
	t->command[n] = 0;
	flatten(t->command);
	return 0;
}

static int can_end(const struct task *t)
{
	return t->pid > 1 && t->pid != getpid() && t->command[0] && t->state != 'Z';
}

static void list(FILE *out)
{
	DIR *dir = opendir("/proc");
	if (!dir) return;
	double seconds = 0;
	FILE *uptime = fopen("/proc/uptime", "r");
	if (uptime) {
		fscanf(uptime, "%lf", &seconds);
		fclose(uptime);
	}
	fprintf(out, "%.2f\t%ld\n", seconds, sysconf(_SC_CLK_TCK));
	struct dirent *entry;
	while ((entry = readdir(dir))) {
		int pid = atoi(entry->d_name);
		struct task t;
		if (pid <= 0 || sample(pid, &t)) continue;
		fprintf(out, "%d\t%llu\t%llu\t%d\t%c\t%s\t%s\t%d\n",
		        pid, t.start, t.ticks, t.parent, t.state, t.name, t.command, can_end(&t));
	}
	closedir(dir);
}

static void details(FILE *out, int pid)
{
	char path[64], target[PATH_MAX];
	snprintf(path, sizeof(path), "/proc/%d/cwd", pid);
	ssize_t n = readlink(path, target, sizeof(target)-1);
	target[n < 0 ? 0 : n] = 0;
	flatten(target);
	fprintf(out, "%s\n", target);
	snprintf(path, sizeof(path), "/proc/%d/fd", pid);
	DIR *dir = opendir(path);
	if (!dir) return;
	struct dirent *entry;
	while ((entry = readdir(dir))) {
		if (entry->d_name[0] == '.') continue;
		n = readlinkat(dirfd(dir), entry->d_name, target, sizeof(target)-1);
		if (n < 0) continue;
		target[n] = 0;
		flatten(target);
		fprintf(out, "%s\t%s\n", entry->d_name, target);
	}
	closedir(dir);
}

static void handle(int fd, int view, struct request *req)
{
	int get = !strcmp(req->method, "GET");
	if (get && !strcmp(req->path, "/")) {
		http_file(fd, view, "/usr/share/processes/index.html", "text/html; charset=utf-8");
		return;
	}
	int listing = get && !strcmp(req->path, "/list");
	int post = !strcmp(req->method, "POST");
	int end = post && !strcmp(req->path, "/end");
	struct task t;
	if (!listing) {
		int pid;
		unsigned long long start;
		char extra;
		if ((!end && (!post || strcmp(req->path, "/details"))) ||
		    sscanf(req->body, "%d:%llu%c", &pid, &start, &extra) != 2 || pid <= 0) {
			http_text(fd, "400 Bad Request", "Invalid process");
			return;
		}
		// Pin the exact task before checking its start time. A recycled PID
		// must never receive the signal intended for a previous row.
		int handle = end ? syscall(SYS_pidfd_open, pid, 0) : -1;
		if (sample(pid, &t) || t.start != start) {
			if (handle >= 0) close(handle);
			http_text(fd, "409 Conflict", "Process has exited");
			return;
		}
		if (end) {
			if (!can_end(&t)) http_text(fd, "403 Forbidden", "Protected process");
			else if (handle < 0) http_text(fd, "503 Unavailable", "Cannot identify this process safely");
			else if (syscall(SYS_pidfd_send_signal, handle, SIGTERM, NULL, 0))
				http_text(fd, "409 Conflict", strerror(errno));
			else http_text(fd, "200 OK", "Sent SIGTERM");
			if (handle >= 0) close(handle);
			return;
		}
	}
	char *text = NULL;
	size_t length = 0;
	FILE *out = open_memstream(&text, &length);
	if (!out) err(1, "processes");
	if (listing) list(out);
	else details(out, t.pid);
	if (fclose(out) || !length) http_text(fd, "500 Internal Server Error", "Cannot read /proc");
	else http_reply(fd, "200 OK", "text/plain; charset=utf-8", text, length);
	free(text);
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
	return 0;
}
