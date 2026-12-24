// SPDX-License-Identifier: MIT
#define _GNU_SOURCE
#include <err.h>
#include "view.h"

int main(int argc, char **argv)
{
	if (argc != 2 || !*argv[1] || strpbrk(argv[1], "\r\n"))
		errx(2, "usage: view URL");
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
