#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

/* A transfer into an inaccessible page must return the valid prefix. */
enum { valid = 100, length = 200, stack_size = 64 * 1024 };

static char *end;

static int writer(void *arg)
{
	int fd = *(int *)arg;
	ssize_t written;

	for (int i = 0; i < valid; i++)
		end[i - valid] = 'w';
	written = write(fd, end - valid, length);
	return written == valid ? 0 : 1;
}

int main(void)
{
	char *stack = malloc(stack_size);
	struct timespec pause = { .tv_nsec = 100 * 1000 * 1000 };
	char buffer[length];
	int status, fd, zero;
	ssize_t got;
	pid_t pid;

	if (!stack)
		test_perror("malloc");
	if (mkdir("/tmp", 01777) == -1 && errno != EEXIST)
		test_perror("mkdir /tmp");
	size_t page = getpagesize();
	char *mapping = mmap(NULL, 2 * page, PROT_READ | PROT_WRITE,
			     MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	if (mapping == MAP_FAILED)
		test_perror("mmap");
	end = mapping + page;
	if (mprotect(end, page, PROT_NONE) == -1)
		test_perror("protect second page");
	fd = open("/tmp/partial-copy", O_RDWR | O_CREAT | O_TRUNC, 0600);
	if (fd == -1)
		test_perror("open");

	/* The writer may spin in the kernel; run it where it can be killed. */
	pid = clone(writer, stack + stack_size, SIGCHLD, &fd);
	if (pid == -1)
		test_perror("clone writer");
	for (int i = 0; i < 50; i++) {
		pid_t done = waitpid(pid, &status, WNOHANG);

		if (done == pid)
			break;
		if (done == -1)
			test_perror("waitpid writer");
		if (i == 49) {
			kill(pid, SIGKILL);
			waitpid(pid, &status, 0);
			test_fail("write across PROT_NONE hung");
		}
		nanosleep(&pause, 0);
	}
	if (!WIFEXITED(status) || WEXITSTATUS(status) != 0)
		test_fail("write across PROT_NONE was not short");

	if (pread(fd, buffer, length, 0) != valid)
		test_perror("pread written prefix");
	for (int i = 0; i < valid; i++)
		if (buffer[i] != 'w')
			test_fail("short write stored the wrong bytes");

	/* A read into the same range fills the valid prefix. */
	memset(buffer, 'r', sizeof(buffer));
	if (pwrite(fd, buffer, sizeof(buffer), 0) != sizeof(buffer))
		test_perror("pwrite");
	got = pread(fd, end - valid, length, 0);
	if (got != valid)
		test_fail("read across PROT_NONE was not short");
	for (int i = 0; i < valid; i++)
		if (end[i - valid] != 'r')
			test_fail("short read stored the wrong bytes");

	/* Zeroing the same range, as a read from /dev/zero does, also stops. */
	if (mknod("/tmp/zero", S_IFCHR | 0600, makedev(1, 5)) == -1)
		test_perror("mknod /dev/zero");
	zero = open("/tmp/zero", O_RDONLY);
	if (zero == -1)
		test_perror("open /dev/zero");
	memset(end - valid, 'r', valid);
	got = read(zero, end - valid, length);
	if (got != valid)
		test_fail("zeroing across PROT_NONE was not short");
	for (int i = 0; i < valid; i++)
		if (end[i - valid] != 0)
			test_fail("short zeroing left the wrong bytes");

	if (munmap(mapping, 2 * page) == -1)
		test_perror("munmap");
	free(stack);
	test_pass();
}
