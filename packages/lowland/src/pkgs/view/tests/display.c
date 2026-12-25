// SPDX-License-Identifier: MIT

// A display on a Unix socket: prints the first request, then closes the view.
#include <err.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

int main(int argc, char **argv)
{
	struct sockaddr_un addr = { .sun_family = AF_UNIX };
	if (argc != 2 || strlen(argv[1]) >= sizeof(addr.sun_path))
		errx(2, "usage: display PATH");
	strcpy(addr.sun_path, argv[1]);
	int listener = socket(AF_UNIX, SOCK_STREAM, 0);
	if (listener < 0 || bind(listener, (struct sockaddr *)&addr, sizeof(addr)) ||
	    listen(listener, 1))
		err(1, "listen");
	puts("ready");
	fflush(stdout);
	int fd = accept(listener, NULL, NULL);
	if (fd < 0)
		err(1, "accept");
	char byte;
	while (read(fd, &byte, 1) == 1) {
		putchar(byte);
		if (byte == '\n')
			return 0;
	}
	return 1;
}
