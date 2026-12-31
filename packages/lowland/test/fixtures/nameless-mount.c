#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <unistd.h>

/*
 * Mounts a tmpfs without a source at argv[1] and unmounts it, many times. The
 * kernel calls such a mount "none", a constant that it must not free, and
 * warns if it does.
 */

#define WARNED (1 << 9) /* TAINT_WARN */

static char text[65536];

static const char *read_file(const char *path)
{
	int fd = open(path, O_RDONLY);
	ssize_t size = 0, part;

	while ((part = read(fd, text + size, sizeof(text) - 1 - size)) > 0)
		size += part;
	if (part == -1) {
		perror(path);
		exit(1);
	}
	close(fd);
	text[size] = 0;
	return text;
}

int main(int argc, char **argv)
{
	int i;

	if (argc != 2)
		return 2;
	for (i = 0; i < 100; i++) {
		if (mount(NULL, argv[1], "tmpfs", 0, NULL)) {
			perror("mount");
			return 1;
		}
		if (!strstr(read_file("/proc/self/mountinfo"), " - tmpfs none ")) {
			fprintf(stderr, "no mount named none:\n%s", text);
			return 1;
		}
		if (umount(argv[1])) {
			perror("umount");
			return 1;
		}
	}
	sleep(1); /* The kernel frees a mount a moment after umount() returns. */
	if (atoi(read_file("/proc/sys/kernel/tainted")) & WARNED) {
		fprintf(stderr, "the kernel warned\n");
		return 1;
	}
	return 0;
}
