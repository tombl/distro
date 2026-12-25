// SPDX-License-Identifier: MIT
#define _GNU_SOURCE
#include "http.h"
#include <ctype.h>
#include <err.h>
#include <fcntl.h>
#include <libgen.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static void usage(void)
{
	fprintf(stderr, "usage: preview [-t extension] [file | -]\n");
	exit(2);
}

static void send_input(int fd, int view, int input, int regular)
{
	dprintf(fd, "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n"
		"Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n"
		"%sConnection: close\r\n\r\n", regular ? "" : "X-Stream: 1\r\n");
	http_stream(fd, view, input);
	close(input);
}

// A link is an explicit request for data, never a new document served at
// the app's origin. Don't block on a FIFO or read a device when following it.
static void follow(int fd, int view, struct request *req)
{
	const char *path = req->body;
	struct stat st;
	if (!req->size || *path == '/' || strlen(path) != req->size) {
		http_text(fd, "400 Bad Request", "Expected a relative path");
		return;
	}
	if (stat(path, &st) || !S_ISREG(st.st_mode)) {
		http_text(fd, "404 Not Found", "No such file");
		return;
	}
	int input = open(path, O_RDONLY | O_NONBLOCK);
	if (input < 0 || fstat(input, &st) || !S_ISREG(st.st_mode)) {
		if (input >= 0) close(input);
		http_text(fd, "403 Forbidden", "Cannot read file");
		return;
	}
	send_input(fd, view, input, 1);
}

int main(int argc, char **argv)
{
	const char *type = "";
	int opt;
	while ((opt = getopt(argc, argv, "t:")) != -1) {
		if (opt != 't') usage();
		type = optarg + (optarg[0] == '.');
		if (!*type || strlen(type) > 32) usage();
		for (const char *s = type; *s; s++)
			if (!isalnum((unsigned char)*s)) usage();
	}
	const char *path = argv[optind];
	int pipe_input = !path || !strcmp(path, "-");
	if (argc - optind > 1 || (pipe_input && isatty(0))) usage();
	int input = pipe_input ? 0 : open(path, O_RDONLY);
	if (input < 0) err(1, "%s", path);
	struct stat st;
	if (fstat(input, &st)) err(1, "stat");
	if (S_ISDIR(st.st_mode)) errx(1, "expected a file, got a directory");

	struct listener server = http_listen();
	char fragment[64];
	snprintf(fragment, sizeof(fragment), "#type=%s&file=", type);
	const char *slash = pipe_input ? NULL : strrchr(path, '/');
	int view = http_present(server, fragment, pipe_input ? "" : slash ? slash + 1 : path);
	if (slash && chdir(dirname(argv[optind]))) err(1, "document directory");
	int fd;
	while ((fd = http_accept(server, view)) >= 0) {
		struct request req;
		if (!http_request(fd, &req, PATH_MAX)) {
			if (!strcmp(req.method, "POST") && !strcmp(req.path, "/follow"))
				follow(fd, view, &req);
			else if (strcmp(req.method, "GET")) http_text(fd, "405 Method Not Allowed", "Use GET");
			else if (!strcmp(req.path, "/"))
				http_file(fd, view, APP_SHARE "/preview/index.html", "text/html; charset=utf-8");
			else if (!strcmp(req.path, "/reader.js"))
				http_file(fd, view, APP_SHARE "/preview/reader.js", "text/javascript");
			else if (!strcmp(req.path, "/data") && input >= 0) {
				send_input(fd, view, input, S_ISREG(st.st_mode));
				input = -1; // Reader code can still be requested after EOF.
			} else http_text(fd, "404 Not Found", "Unknown resource");
			free(req.body);
		}
		close(fd);
	}
	return 0;
}
