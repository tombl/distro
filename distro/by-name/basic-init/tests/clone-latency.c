#define _GNU_SOURCE
#include "test.h"

#include <sched.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

enum { stack_size = 64 * 1024 };

struct child_args {
	volatile unsigned char *memory;
	size_t pages;
	size_t page_size;
};

static uint64_t monotonic_nanoseconds(void)
{
	struct timespec now;

	if (clock_gettime(CLOCK_MONOTONIC, &now) == -1)
		test_perror("clock_gettime");
	return (uint64_t)now.tv_sec * 1000000000 + now.tv_nsec;
}

static int child(void *opaque)
{
	struct child_args *args = opaque;

	if (args->pages) {
		size_t last = args->pages * args->page_size - 1;
		if (args->memory[last] != 0x5a)
			return 1;
		args->memory[last] = 0x33;
	}
	return 0;
}

int main(void)
{
	static const size_t pages[] = { 0, 128, 512, 1024 };
	char *stack = malloc(stack_size);
	size_t page_size = getpagesize();

	if (!stack)
		test_perror("malloc");
	for (size_t i = 0; i < sizeof(pages) / sizeof(pages[0]); i++) {
		struct child_args args = { .pages = pages[i], .page_size = page_size };
		size_t length = pages[i] * page_size;
		uint64_t before, cloned, reaped;
		int status;
		pid_t pid;

		if (length) {
			args.memory = mmap(NULL, length, PROT_READ | PROT_WRITE,
					   MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
			if (args.memory == MAP_FAILED)
				test_perror("mmap");
			/* Measure cloning resident pages, not an untouched VMA. */
			for (size_t n = 1; n <= pages[i]; n++)
				args.memory[n * page_size - 1] = 0x5a;
		}
		before = monotonic_nanoseconds();
		pid = clone(child, stack + stack_size, SIGCHLD, &args);
		cloned = monotonic_nanoseconds();
		if (pid == -1)
			test_perror("latency clone");
		if (waitpid(pid, &status, 0) == -1)
			test_perror("waitpid");
		reaped = monotonic_nanoseconds();
		if (!WIFEXITED(status) || WEXITSTATUS(status) != 0)
			test_fail("latency clone child observed wrong data");
		if (length && args.memory[length - 1] != 0x5a)
			test_fail("child dirtied the parent's last page");
		printf("clone latency: pages=%zu bytes=%zu syscall_us=%llu total_us=%llu\n",
		       pages[i], length,
		       (unsigned long long)((cloned - before) / 1000),
		       (unsigned long long)((reaped - before) / 1000));
		if (length && munmap((void *)args.memory, length))
			test_perror("munmap");
	}

	free(stack);
	test_pass();
}
