#define _GNU_SOURCE
#include "test.h"

#include <sched.h>
#include <signal.h>
#include <sys/mman.h>
#include <sys/wait.h>

static volatile int global_value = 17;

static int use_remaining_space(void *arg)
{
	volatile unsigned char *heap = arg;
	size_t page = getpagesize();
	volatile unsigned char *p;

	if (global_value != 17 || heap[0] != 0x5a || heap[4095] != 0xa5)
		return 1;
	p = mmap(NULL, 2 * page, PROT_READ | PROT_WRITE,
		 MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	if (p == MAP_FAILED)
		return 2;
	p[2 * page - 1] = 0x73;
	if (mmap(NULL, page, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0) != MAP_FAILED ||
	    errno != ENOMEM)
		return 3;

	global_value = 91;
	heap[0] = 0x91;
	return 0;
}

int main(void)
{
	const size_t stack_size = 64 * 1024;
	unsigned char *stack = malloc(stack_size);
	unsigned char *heap = malloc(4096);
	int status;
	pid_t pid;

	if (!stack || !heap)
		test_perror("malloc");
	heap[0] = 0x5a;
	heap[4095] = 0xa5;
	test_limit_address_space(2 * getpagesize());

	pid = clone(use_remaining_space, stack + stack_size, SIGCHLD, heap);
	if (pid == -1)
		test_perror("private clone");
	if (waitpid(pid, &status, 0) != pid)
		test_perror("waitpid");
	if (!WIFEXITED(status) || WEXITSTATUS(status) != 0)
		test_fail("clone child lost its mappings or limit");

	/* The child's private writes and virtual allocations are independent. */
	if (use_remaining_space(heap))
		test_fail("private clone changed the parent's mappings or limit");
	free(heap);
	free(stack);
	test_pass();
}
