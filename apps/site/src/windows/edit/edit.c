// SPDX-License-Identifier: MIT
#define _GNU_SOURCE
#include "http.h"
#include <err.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <linux/fs.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#define LIMIT (4 * 1024 * 1024)

struct snapshot {
	char *data;
	size_t size;
	mode_t mode;
};

static const char *name;
static struct snapshot saved;
// Why the file could not be opened, shown in place of its text.
static const char *unreadable;

static int read_all(int fd, char *buf, size_t size)
{
	while (size) {
		ssize_t n = read(fd, buf, size);
		if (n < 0 && errno == EINTR) continue;
		if (n <= 0) return -1;
		buf += n;
		size -= n;
	}
	return 0;
}

// A missing file and an existing empty file are distinct until the first save.
static const char *snapshot(struct snapshot *out)
{
	int fd = open(name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
	if (fd < 0) return errno == ENOENT ? NULL : strerror(errno);
	struct stat st;
	const char *error = NULL;
	if (fstat(fd, &st)) error = strerror(errno);
	else if (!S_ISREG(st.st_mode)) error = "Expected a regular file";
	else if (st.st_nlink != 1) error = "Cannot replace a hard-linked file";
	else if (st.st_size > LIMIT) error = "File exceeds 4 MiB";
	else {
		out->mode = st.st_mode & 0777;
		out->size = st.st_size;
		out->data = malloc(out->size + 1);
		char extra;
		if (!out->data || read_all(fd, out->data, out->size) || read(fd, &extra, 1) != 0)
			error = "Could not read a stable file";
		else if (memchr(out->data, 0, out->size)) error = "File contains NUL bytes";
	}
	close(fd);
	return error;
}

// Stage beside the target, so a failed write or rename leaves the original
// intact, and reach the disk before answering: a reload cuts power.
static const char *stage_and_rename(int dir, const char *data, size_t size)
{
	char tmp[] = ".edit-XXXXXX";
	int fd = mkstemp(tmp);
	if (fd < 0) return strerror(errno);
	struct snapshot now = {0};
	const char *error = snapshot(&now);
	if (!error && (!!saved.data != !!now.data || saved.size != now.size ||
	    (now.data && memcmp(now.data, saved.data, now.size))))
		error = "File changed on disk";
	mode_t mask = umask(0);
	umask(mask);
	if (!error && (http_write(fd, data, size) ||
	    fchmod(fd, now.data ? now.mode : 0666 & ~mask) || fsync(fd) ||
	    syscall(SYS_renameat2, AT_FDCWD, tmp, AT_FDCWD, name, now.data ? 0 : RENAME_NOREPLACE) ||
	    fsync(dir))) error = strerror(errno);
	close(fd);
	unlink(tmp);
	free(now.data);
	return error;
}

static const char *replace(char *data, size_t size)
{
	// Another editor must not write the file between the check and the rename.
	int dir = open(".", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
	const char *error = dir < 0 || flock(dir, LOCK_EX) ? strerror(errno) :
		stage_and_rename(dir, data, size);
	if (dir >= 0) close(dir);
	if (!error) {
		free(saved.data);
		saved.data = data;
		saved.size = size;
	}
	return error;
}

// Split a path into a working directory and a final component, so saves
// stage beside the target. On failure the previous directory is kept.
static const char *enter(char *path)
{
	char *slash = strrchr(path, '/');
	if (!slash) return *path ? path : NULL;
	*slash = 0;
	if (chdir(*path ? path : "/")) return NULL;
	return slash[1] ? slash + 1 : NULL;
}

// An untitled buffer names its file once, on first save. The name must not
// exist yet, so the create-only rename in replace() keeps its usual guarantee.
static void choose(int fd, struct request *req)
{
	static char path[PATH_MAX];
	if (name || !req->size || req->size >= sizeof(path) || memchr(req->body, 0, req->size)) {
		http_text(fd, "400 Bad Request", "Expected a new file name");
		return;
	}
	memcpy(path, req->body, req->size);
	path[req->size] = 0;
	int cwd = open(".", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
	const char *base = enter(path);
	struct snapshot now = {0};
	const char *error = !base ? "Expected a file name in an existing folder" :
		(name = base, snapshot(&now));
	if (!error && now.data) error = "File already exists";
	free(now.data);
	if (error) {
		name = NULL;
		if (cwd >= 0 && fchdir(cwd)) err(1, "restore folder");
		http_text(fd, "409 Conflict", error);
	} else http_text(fd, "200 OK", base);
	if (cwd >= 0) close(cwd);
}

static void handle(int fd, int view, struct request *req)
{
	int get = !strcmp(req->method, "GET");
	if (get && !strcmp(req->path, "/")) {
		http_file(fd, view, APP_SHARE "/edit/index.html", "text/html; charset=utf-8");
		return;
	}
	if (!strcmp(req->method, "POST") && !strcmp(req->path, "/name")) {
		choose(fd, req);
		return;
	}
	if (strcmp(req->path, "/file")) {
		http_text(fd, "404 Not Found", "Unknown resource");
		return;
	}
	if (unreadable) {
		http_text(fd, "409 Conflict", unreadable);
		return;
	}
	if (get) {
		dprintf(fd, "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n"
			"Cache-Control: no-store\r\nConnection: close\r\nContent-Length: %zu\r\n"
			"X-New-File: %d\r\n\r\n", saved.size, !saved.data);
		http_write(fd, saved.data, saved.size);
		return;
	}
	if (strcmp(req->method, "PUT")) {
		http_text(fd, "405 Method Not Allowed", "Use GET or PUT");
		return;
	}
	const char *error = !name ? "Choose a file name" :
		memchr(req->body, 0, req->size) ? "Text contains NUL bytes" :
		replace(req->body, req->size);
	if (error) http_text(fd, "409 Conflict", error);
	else {
		req->body = NULL; // The new snapshot owns the request body.
		http_text(fd, "200 OK", "Saved");
	}
}

int main(int argc, char **argv)
{
	if (argc > 2 || (argc == 2 && !*argv[1])) {
		fprintf(stderr, "usage: edit [FILE]\n");
		return 2;
	}
	// Without a file, start an untitled buffer that is named on first save.
	if (argc == 2) {
		const char *path = argv[1];
		char *slash = strrchr(argv[1], '/');
		if (slash && !slash[1]) errx(1, "Expected a file name");
		if (!(name = enter(argv[1]))) err(1, "%s", path);
		// Files and the launcher have no terminal to show an error in.
		if ((unreadable = snapshot(&saved))) warnx("%s: %s", name, unreadable);
	}
	struct listener server = http_listen();
	int view = http_present(server, "#file=", name ? name : "");
	int fd;
	while ((fd = http_accept(server, view)) >= 0) {
		struct request req;
		if (!http_request(fd, &req, LIMIT)) {
			handle(fd, view, &req);
			free(req.body);
		}
		close(fd);
	}
	return !saved.data || unreadable;
}
