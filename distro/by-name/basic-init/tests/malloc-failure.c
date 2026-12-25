/*
 * What a program sees when malloc runs out of memory: the payload doesn't fit,
 * or the metadata that would describe it doesn't.
 *
 * The second case counts on malloc's second metadata reserve (four pages) being
 * bigger than the gap that freeing `first` leaves (just over two). If it fit,
 * the metadata would take the gap, and no room for a payload would be left.
 */
#define _DEFAULT_SOURCE
#include "test.h"

#include <stdint.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <unistd.h>

enum {
	page_size = 64 * 1024,
	limit_growth_pages = 64,
	large_allocation = 128 * 1024,
};

extern void *__malloc_alloc_meta(void);

static void exec_with_memory_limit(void)
{
	struct rlimit limit;
	char *argv[] = { "/init", "limited", NULL };

	if (getrlimit(RLIMIT_AS, &limit) == -1)
		test_perror("getrlimit");
	limit.rlim_cur = (__builtin_wasm_memory_size(0) + limit_growth_pages) *
			 (rlim_t)page_size;
	if (setrlimit(RLIMIT_AS, &limit) == -1)
		test_perror("setrlimit");
	execv("/init", argv);
	test_perror("execv");
}

static void expect_enomem(void *allocation)
{
	if (allocation != NULL)
		test_fail("an allocation beyond the memory limit succeeded");
	if (errno != ENOMEM)
		test_fail("a failed allocation did not report ENOMEM");
	errno = 0;
}

int main(int argc, char **argv)
{
	unsigned char *first;
	unsigned char *second;
	unsigned char *both;

	if (argc != 2 || strcmp(argv[1], "limited") != 0)
		exec_with_memory_limit();

	/* The first malloc reserves metadata, so the next two are neighbours.
	 * Then nothing is left to grow into. */
	if (!malloc(large_allocation))
		test_perror("malloc");
	first = malloc(large_allocation);
	second = malloc(large_allocation);
	if (!first || !second)
		test_perror("malloc");
	memset(second, 42, large_allocation);
	for (intptr_t step = limit_growth_pages * page_size; step; step /= 2)
		while (sbrk(step) != (void *)-1)
			;

	/* There is metadata, but no room for the payload. */
	errno = 0;
	expect_enomem(malloc(large_allocation));
	expect_enomem(realloc(second, 2 * large_allocation));
	for (size_t i = 0; i < large_allocation; i++)
		if (second[i] != 42)
			test_fail("a failed realloc changed its buffer");

	/* There is room for the payload, but no metadata to describe it. */
	free(first);
	while (__malloc_alloc_meta())
		;
	errno = 0;
	expect_enomem(malloc(large_allocation));

	/* The program carries on. This only fits if the failed malloc gave its
	 * payload back. */
	free(second);
	both = malloc(2 * large_allocation);
	if (!both)
		test_fail("a failed malloc leaked its payload allocation");
	memset(both, 7, 2 * large_allocation);
	free(both);

	test_pass();
}
