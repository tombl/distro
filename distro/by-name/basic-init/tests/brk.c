#define _DEFAULT_SOURCE
#include "test.h"

#include <stddef.h>
#include <stdint.h>
#include <unistd.h>

/*
 * A program that never frees gets musl's simple malloc, which takes its memory
 * from the break. Nothing here may call free(), realloc() or calloc().
 */
static void check_malloc_beside_sbrk(void)
{
	enum { rounds = 96, step = 1021, own_size = 4097 };
	unsigned char *block[rounds];
	unsigned char *own[rounds];

	for (size_t i = 0; i < rounds; i++) {
		size_t size = 1 + i * step;

		block[i] = malloc(size);
		if (!block[i])
			test_perror("malloc");
		if (block[i] + size > (unsigned char *)sbrk(0))
			test_fail("malloc returned memory past the break");
		memset(block[i], 1 + i, size);

		own[i] = NULL;
		if (i % 3)
			continue;
		own[i] = sbrk(own_size);
		if (own[i] == (void *)-1)
			test_perror("sbrk");
		memset(own[i], 0xff, own_size);
	}
	for (size_t i = 0; i < rounds; i++) {
		for (size_t j = 0; j < 1 + i * step; j++)
			if (block[i][j] != 1 + i)
				test_fail("a malloc block was overwritten");
		for (size_t j = 0; own[i] && j < own_size; j++)
			if (own[i][j] != 0xff)
				test_fail("malloc returned the program's sbrk memory");
	}
}

static void check_malloc_near_2gb(void)
{
	enum { size = 100 };
	unsigned char *earlier = malloc(size);
	void *volatile huge;
	void *before;

	if (!earlier)
		test_perror("malloc");
	memset(earlier, 42, size);

	/* Rounded up to a page, this is a negative number to sbrk. */
	before = sbrk(0);
	errno = 0;
	huge = malloc(PTRDIFF_MAX);
	if (huge)
		test_fail("malloc of nearly 2 GB succeeded");
	if (errno != ENOMEM)
		test_perror("malloc of nearly 2 GB");
	if (sbrk(0) != before)
		test_fail("a failed malloc moved the break");
	for (size_t i = 0; i < size; i++)
		if (earlier[i] != 42)
			test_fail("a failed malloc changed an earlier block");
}

int main(void)
{
	char message[96];
	char *start = sbrk(0);
	char *end;
	void *previous;

	if (start == (void *)-1)
		test_perror("sbrk");
	previous = sbrk(1);
	if (previous == (void *)-1)
		test_perror("sbrk");
	if (previous != start)
		test_fail("sbrk did not return the previous break");
	end = sbrk(0);
	if (end != start + 1) {
		snprintf(message, sizeof(message),
			 "sbrk rounded the program break: got %p, want %p",
			 end, start + 1);
		test_fail(message);
	}
	check_malloc_beside_sbrk();
	check_malloc_near_2gb();
	check_malloc_beside_sbrk();

	test_pass();
}
