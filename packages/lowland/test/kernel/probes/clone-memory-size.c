#define _GNU_SOURCE
#include "test.h"

#include <sched.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

enum {
	page_size = 64 * 1024,
	stack_size = 64 * 1024,
};

static int child(void *pages)
{
	return __builtin_wasm_memory_size(0) == *(size_t *)pages ? 0 : 1;
}

int main(void)
{
	static const size_t growth_pages[] = { 0, 128, 512, 1024 };
	char *stack = malloc(stack_size);
	size_t initial_pages = __builtin_wasm_memory_size(0);
	size_t i;

	if (!stack)
		test_perror("malloc");
	for (i = 0; i < sizeof(growth_pages) / sizeof(growth_pages[0]); i++) {
		size_t pages = initial_pages + growth_pages[i];
		volatile unsigned char *last;
		int status;
		pid_t pid;

		if (__builtin_wasm_memory_size(0) < pages &&
		    __builtin_wasm_memory_grow(
			    0, pages - __builtin_wasm_memory_size(0)) == SIZE_MAX)
			test_fail("growing linear memory");
		last = (void *)(pages * (size_t)page_size - 1);
		*last = (unsigned char)i;
		pid = clone(child, stack + stack_size, SIGCHLD, &pages);
		if (pid == -1)
			test_perror("clone");
		if (waitpid(pid, &status, 0) == -1)
			test_perror("waitpid");
		if (!WIFEXITED(status) || WEXITSTATUS(status) != 0)
			test_fail("clone child observed wrong memory size");
	}

	free(stack);
	test_pass();
}
