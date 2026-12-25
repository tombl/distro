// SPDX-License-Identifier: MIT
#define _GNU_SOURCE
#include <err.h>
#include "view.h"

int main(int argc, char **argv)
{
	if (argc != 2 || !*argv[1] || strpbrk(argv[1], "\r\n"))
		errx(2, "usage: view URL");
	// The display drops any other URL, which looks as if someone closed the view.
	if (strncmp(argv[1], "http://localhost", 16) && strncmp(argv[1], "http://127.0.0.1", 16))
		errx(2, "expected a URL on localhost: %s", argv[1]);
	if (!getenv("LOWLAND_DISPLAY"))
		errx(1, "no vsock display");
	int fd = view_open(argv[1], NULL);
	if (fd < 0)
		err(1, "open view");
	char byte;
	while (read(fd, &byte, 1) < 0)
		if (errno != EINTR)
			err(1, "wait for display");
	close(fd);
	return 0;
}
