// SPDX-License-Identifier: MIT
#define _GNU_SOURCE
#include "http.h"
#include <err.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

int main(int argc, char **argv)
{
	if (argc > 1 && !strcmp(argv[1], "--")) { argc--; argv++; }
	const char *path = argv[1];
	int from_pipe = !path || !strcmp(path, "-");
	if (argc > 2 || (from_pipe && isatty(0))) {
		fprintf(stderr, "usage: plot [file | -]\n");
		return 2;
	}
	int input = from_pipe ? STDIN_FILENO : open(path, O_RDONLY);
	if (input < 0) err(1, "%s", path);
	struct stat st;
	if (fstat(input, &st)) err(1, "stat");
	if (S_ISDIR(st.st_mode)) errx(1, "expected a file, got a directory");

	struct listener server = http_listen();
	const char *slash = from_pipe ? NULL : strrchr(path, '/');
	int view = http_present(server, "#file=", from_pipe ? "" : slash ? slash + 1 : path);
	int fd;
	while ((fd = http_accept(server, view)) >= 0) {
		struct request req;
		if (!http_request(fd, &req, 0)) {
			if (strcmp(req.method, "GET")) http_text(fd, "405 Method Not Allowed", "Use GET");
			else if (!strcmp(req.path, "/"))
				http_file(fd, view, APP_SHARE "/plot/index.html", "text/html; charset=utf-8");
			else if (!strcmp(req.path, "/data") && input >= 0) {
				dprintf(fd, "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\n"
					"Cache-Control: no-store\r\nConnection: close\r\n\r\n");
				http_stream(fd, view, input);
				close(input);
				input = -1;
			} else http_text(fd, "404 Not Found", "Unknown resource");
			free(req.body);
		}
		close(fd);
	}
	return 0;
}
