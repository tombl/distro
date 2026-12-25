// Times a system call that does no work, and copying a process of growing
// size, and powers off.
#define _GNU_SOURCE
#include <sched.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/reboot.h>
#include <sys/wait.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

enum {
	page_size = 64 * 1024,
	stack_size = 64 * 1024,
	rounds = 6,
	calls = 1000000,
	clones = 20,
};

static uint64_t nanoseconds(void)
{
	struct timespec now;

	clock_gettime(CLOCK_MONOTONIC, &now);
	return (uint64_t)now.tv_sec * 1000000000 + now.tv_nsec;
}

static int child(void *unused)
{
	(void)unused;
	return 0;
}

static void time_syscalls(void)
{
	for (int round = 0; round < rounds; round++) {
		uint64_t start = nanoseconds();

		for (int i = 0; i < calls; i++)
			getppid();
		printf("getppid %.2f ns\n", (double)(nanoseconds() - start) / calls);
	}
}

static void time_clones(size_t mebibytes)
{
	size_t pages = mebibytes * 1024 * 1024 / page_size;
	size_t current = __builtin_wasm_memory_size(0);
	char *stack = malloc(stack_size);

	if (!stack || (current < pages &&
		       __builtin_wasm_memory_grow(0, pages - current) == SIZE_MAX)) {
		puts("out of memory");
		return;
	}
	for (int round = 0; round < rounds; round++) {
		uint64_t cloning = 0, total = 0;

		for (int i = 0; i < clones; i++) {
			uint64_t start = nanoseconds();
			pid_t pid = clone(child, stack + stack_size, SIGCHLD, NULL);

			cloning += nanoseconds() - start;
			if (pid == -1 || waitpid(pid, NULL, 0) != pid)
				perror("clone");
			total += nanoseconds() - start;
		}
		printf("clone-%zuMiB %.2f us\n", mebibytes, cloning / 1e3 / clones);
		printf("clone-and-wait-%zuMiB %.2f us\n", mebibytes, total / 1e3 / clones);
	}
	free(stack);
}

int main(void)
{
	time_syscalls();
	time_clones(16);
	time_clones(32);
	time_clones(64);
	time_clones(128);
	fflush(stdout);
	tcdrain(STDOUT_FILENO);
	reboot(RB_POWER_OFF);
}
