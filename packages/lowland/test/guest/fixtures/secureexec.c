#define _GNU_SOURCE

#include <elf.h>
#include <fcntl.h>
#include <grp.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

/*
 * `secureexec report` prints AT_SECURE and AT_EUID as the kernel wrote them
 * to /proc/self/auxv. getauxval(AT_SECURE) will not do: musl answers it from
 * its own uid check.
 *
 * `secureexec drop <program>`, run as root, becomes uid and gid 65534 and
 * execs `<program> report`.
 */

static long raw_auxv(unsigned long type)
{
	unsigned long entry[2];
	long value = -1;
	int fd = open("/proc/self/auxv", O_RDONLY | O_CLOEXEC);

	if (fd < 0)
		return -1;
	while (read(fd, entry, sizeof(entry)) == sizeof(entry) && entry[0]) {
		if (entry[0] == type) {
			value = (long)entry[1];
			break;
		}
	}
	close(fd);
	return value;
}

int main(int argc, char **argv)
{
	if (argc == 2 && !strcmp(argv[1], "report")) {
		printf("%ld %ld\n", raw_auxv(AT_SECURE), raw_auxv(AT_EUID));
		return 0;
	}
	if (argc == 3 && !strcmp(argv[1], "drop")) {
		if (setgroups(0, NULL) || setresgid(65534, 65534, 65534) ||
		    setresuid(65534, 65534, 65534)) {
			perror("dropping privileges");
			return 1;
		}
		execl(argv[2], argv[2], "report", (char *)NULL);
		perror(argv[2]);
		return 1;
	}
	fprintf(stderr, "usage: %s report | drop <program>\n", argv[0]);
	return 2;
}
