#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <sys/mount.h>
#include <sys/wait.h>
#include <time.h>

/*
 * A process's memory and command line stay readable, and its memory writable,
 * while it computes without ever making a system call, and as it execs and
 * exits in the middle of a read.
 */
enum { stack_size = 64 * 1024, big_size = 3 * 1024 * 1024 + 77, churn = 60 };

#define MAX_ACCESS_NS (1000ULL * 1000 * 1000)

static volatile uint32_t counter;
static volatile uint32_t stop;
static unsigned char *big;

static uint64_t monotonic_ns(void)
{
	struct timespec now;

	clock_gettime(CLOCK_MONOTONIC, &now);
	return (uint64_t)now.tv_sec * 1000000000 + now.tv_nsec;
}

static int spin(void *ready)
{
	/* Grow the memory after the exec or clone that shared it. */
	unsigned char *grown = malloc(big_size);

	if (!grown)
		_exit(2);
	for (int i = 0; i < big_size; i++)
		grown[i] = (unsigned char)(i * 31 + 7);
	big = grown;
	if (write(*(int *)ready, "r", 1) != 1)
		_exit(3);
	while (!stop)
		counter++;
	_exit(counter ? 0 : 4);
}

static int open_proc(pid_t pid, const char *file, int flags)
{
	char path[64];
	int fd;

	snprintf(path, sizeof(path), "/proc/%d/%s", pid, file);
	fd = open(path, flags);
	if (fd == -1)
		test_perror(path);
	return fd;
}

static void peek(int mem, const volatile void *addr, void *to, size_t length)
{
	uint64_t before = monotonic_ns();
	ssize_t got = pread(mem, to, length, (off_t)(uintptr_t)addr);

	if (got != (ssize_t)length)
		test_fail("could not read a busy process's memory");
	if (monotonic_ns() - before > MAX_ACCESS_NS)
		test_fail("reading a busy process's memory took over a second");
}

static void test_busy(void)
{
	char *stack = malloc(stack_size);
	unsigned char *copy = malloc(big_size);
	uint32_t first, second, one = 1;
	unsigned char *address;
	char cmdline[64], byte;
	int ready[2], mem, fd, status;
	ssize_t length;
	pid_t pid;

	if (!stack || !copy || pipe(ready) == -1)
		test_perror("setup");
	pid = clone(spin, stack + stack_size, SIGCHLD, &ready[1]);
	if (pid == -1)
		test_perror("clone");
	if (read(ready[0], &byte, 1) != 1)
		test_perror("read ready");
	mem = open_proc(pid, "mem", O_RDWR);

	/* The kernel may still be returning from the write: let it leave. */
	do
		peek(mem, &counter, &first, sizeof(first));
	while (!first);
	for (int i = 0; i < 200; i++)
		peek(mem, &counter, &second, sizeof(second));
	if (second == first)
		test_fail("a busy process's counter stood still");

	peek(mem, &big, &address, sizeof(address));
	peek(mem, address, copy, big_size);
	for (int i = 0; i < big_size; i++)
		if (copy[i] != (unsigned char)(i * 31 + 7))
			test_fail("a large read returned wrong data");

	fd = open_proc(pid, "cmdline", O_RDONLY);
	length = read(fd, cmdline, sizeof(cmdline));
	if (length <= 0 || !memchr(cmdline, 0, length))
		test_fail("could not read a busy process's command line");
	close(fd);

	if (pwrite(mem, &one, sizeof(one), (off_t)(uintptr_t)&stop) !=
	    sizeof(one))
		test_fail("could not write a busy process's memory");
	if (waitpid(pid, &status, 0) != pid || !WIFEXITED(status) ||
	    WEXITSTATUS(status) != 0)
		test_fail("the busy process did not see the write");
	if (pread(mem, &one, sizeof(one), (off_t)(uintptr_t)&stop) != 0)
		test_fail("an exited process's memory did not reach EOF");
	close(mem);
	free(stack);
	free(copy);
}

static uint32_t marker[256];

/* Marks its own memory, then execs an image that has no such marks. */
static int mark_and_exec(void *unused)
{
	char *argv[] = { "/init", "exit", NULL };

	(void)unused;
	for (int i = 0; i < 256; i++)
		marker[i] = 0x600d0000u + i;
	execv(argv[0], argv);
	_exit(5);
}

/*
 * The host zeroes the memory of a clone that execs and runs the new image in
 * it. A read that began in the old mm must see only the old image, and one
 * through a file that names the old mm must then find nothing.
 */
static void test_exec_and_exit(void)
{
	char *stack = malloc(stack_size);
	unsigned int old_image = 0, gone = 0;

	for (int i = 0; i < 256; i++)
		marker[i] = 0x01d00000u + i;
	for (int i = 0; i < churn; i++) {
		uint32_t seen[256];
		char path[64];
		int status, mem;
		pid_t pid = clone(mark_and_exec, stack + stack_size, SIGCHLD, 0);

		if (pid == -1)
			test_perror("clone");
		snprintf(path, sizeof(path), "/proc/%d/mem", pid);
		mem = open(path, O_RDONLY);
		if (mem == -1 && errno != ESRCH)
			test_perror(path);
		while (mem != -1) {
			ssize_t length = pread(mem, seen, sizeof(seen),
					       (off_t)(uintptr_t)marker);

			if (length <= 0) {
				gone++;
				break;
			}
			for (int j = 0; j < 256; j++) {
				uint32_t value = seen[j] - j;

				/* Opened after the exec, it names the new mm. */
				if (value == 0x600d0000u || value == 0x01d00000u)
					old_image++;
				else if (seen[j] != 0)
					test_fail("read bytes of no image");
			}
		}
		if (mem != -1)
			close(mem);
		if (waitpid(pid, &status, 0) != pid || !WIFEXITED(status) ||
		    WEXITSTATUS(status) != 0)
			test_fail("an exec'ing process failed");
	}
	printf("exec races: %u words of the old image, %u ends\n", old_image,
	       gone);
	free(stack);
}

int main(int argc, char **argv)
{
	if (argc > 1 && strcmp(argv[1], "exit") == 0)
		return 0;
	if (mount("proc", "/proc", "proc", 0, NULL) == -1 && errno != EBUSY)
		test_perror("mount proc");
	test_busy();
	test_exec_and_exit();
	test_pass();
}
