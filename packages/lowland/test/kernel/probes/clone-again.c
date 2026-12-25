#define _GNU_SOURCE
#include "test.h"

#include <sched.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

/*
 * The host may run each copy in the memory of the last one. What that one
 * wrote must be gone, also where the parent holds zeroes, and what the parent
 * wrote since must be there.
 */
enum { PAGE = 4096, PAGES = 256, ROUNDS = 200, GROW = 8 * 1024 * 1024 };

static int data[PAGE] = { 1, 2, 3 };
static unsigned char *pages;
/* What the parent last filled each page with. */
static unsigned char expected[PAGES];

static int child(void *arg)
{
	int round = *(int *)arg;

	if (data[0] != 1 || data[1] != round || data[2] != 3)
		_exit(1);
	for (int page = 0; page < PAGES; page++)
		for (int i = 0; i < PAGE; i++)
			if (pages[page * PAGE + i] != expected[page])
				_exit(2);

	memset(data, 0xff, sizeof(data));
	memset(pages, 0xff, PAGES * PAGE);
	if (round % 10 == 3) {
		void *more = malloc(GROW);

		if (!more)
			_exit(3);
		memset(more, 0xff, GROW);
	}
	if (round % 10 == 5)
		raise(SIGKILL);
	_exit(0);
}

int main(void)
{
	const size_t stack_size = 64 * 1024;
	char *stack = malloc(stack_size);

	pages = calloc(PAGES, PAGE);
	if (!stack || !pages)
		test_perror("malloc");

	for (int round = 0; round < ROUNDS; round++) {
		int page = round * 7 % PAGES, status;
		pid_t pid;

		data[1] = round;
		expected[page] = round % 3 ? round : 0;
		memset(pages + page * PAGE, expected[page], PAGE);
		/* The parent's memory grows too. */
		if (round % 50 == 49 && !calloc(1, GROW / 4))
			test_perror("calloc");

		pid = clone(child, stack + stack_size, SIGCHLD, &round);
		if (pid == -1)
			test_perror("clone");
		if (waitpid(pid, &status, 0) == -1)
			test_perror("waitpid");
		if (round % 10 == 5 ? !WIFSIGNALED(status) : status != 0)
			test_fail("a clone did not have its parent's memory");
	}
	test_pass();
}
