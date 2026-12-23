// SPDX-License-Identifier: MIT
#define _GNU_SOURCE
#include "http.h"
#include <err.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define LIMIT (4 * 1024 * 1024)
#define MAX_ROWS 100000

static void usage(void)
{
	fprintf(stderr, "usage: pick [-0] [file | -]\n");
	exit(2);
}

int main(int argc, char **argv)
{
	int opt, sep = '\n';
	while ((opt = getopt(argc, argv, "0")) != -1) {
		if (opt != '0') usage();
		sep = 0;
	}
	const char *path = argv[optind];
	int from_pipe = !path || !strcmp(path, "-");
	if (argc - optind > 1 || (from_pipe && isatty(0))) usage();
	FILE *in = from_pipe ? stdin : fopen(path, "rb");
	if (!in) err(2, "%s", path);
	char *data = malloc(LIMIT + 1);
	if (!data) err(2, "input");
	size_t size = fread(data, 1, LIMIT + 1, in);
	if (ferror(in)) err(2, "read");
	fclose(in);
	if (!size) return 1;
	if (size > LIMIT) errx(2, "input exceeds 4 MiB");
	if (data[size - 1] != sep) data[size++] = sep;
	size_t count = 0;
	for (size_t i = 0; i < size; i++)
		if (data[i] == sep && ++count > MAX_ROWS) errx(2, "more than 100000 records");

	struct listener server = http_listen();
	int view = http_present(server, sep ? "" : "#0", "");
	int fd;
	while ((fd = http_accept(server, view)) >= 0) {
		struct request req;
		if (!http_request(fd, &req, 10)) {
			if (!strcmp(req.method, "GET") && !strcmp(req.path, "/"))
				http_file(fd, view, APP_SHARE "/pick/index.html", "text/html; charset=utf-8");
			else if (!strcmp(req.method, "GET") && !strcmp(req.path, "/data"))
				http_reply(fd, "200 OK", "application/octet-stream", data, size);
			else if (!strcmp(req.method, "POST") && !strcmp(req.path, "/select")) {
				// Only an index crosses back. Preserve bytes, duplicates and delimiters.
				unsigned long index = strtoul(req.body, NULL, 10);
				if (req.size && strspn(req.body, "0123456789") == req.size && index < count) {
					char *start = data;
					while (index--) start = (char *)memchr(start, sep, data + size - start) + 1;
					char *end = memchr(start, sep, data + size - start);
					http_text(fd, "200 OK", "Selected");
					close(fd);
					close(view);
					if (http_write(STDOUT_FILENO, start, end - start + 1)) err(2, "write");
					return 0;
				}
				http_text(fd, "400 Bad Request", "Unknown record");
			} else http_text(fd, "404 Not Found", "Unknown resource");
			free(req.body);
		}
		close(fd);
	}
	return 1;
}
