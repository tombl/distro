#include "test.h"

#include <sys/mman.h>
#include <stdlib.h>

enum {
	first_size = 128 * 1024,
	small_allocation_count = 256,
	small_size = 1024,
	split_size = 1024 * 1024,
	second_size = 8 * 1024 * 1024,
};

static void check_bytes(const unsigned char *bytes, size_t length,
			unsigned char expected)
{
	for (size_t i = 0; i < length; i++)
		if (bytes[i] != expected)
			test_fail("malloc contents changed across memory growth");
}

int main(void)
{
	unsigned char *first, *second, *split;
	unsigned char *small[small_allocation_count];

	first = malloc(first_size);
	if (!first)
		test_perror("first malloc");
	memset(first, 0x5a, first_size);
	second = malloc(second_size);
	if (!second)
		test_perror("second malloc");
	memset(second, 0xa5, second_size);
	check_bytes(first, first_size, 0x5a);
	check_bytes(second, second_size, 0xa5);
	/* Keeping the first allocation and the next large one live requires
	 * releasing the mapping returned by free() under a tight limit. */
	test_limit_address_space(getpagesize());
	free(second);

	second = malloc(second_size);
	if (!second)
		test_perror("reused malloc");
	memset(second, 0x3c, second_size);
	check_bytes(first, first_size, 0x5a);
	check_bytes(second, second_size, 0x3c);
	free(second);

	second = calloc(1, second_size);
	if (!second)
		test_perror("reused calloc");
	check_bytes(second, second_size, 0);
	free(second);

	split = malloc(split_size);
	if (!split)
		test_perror("smaller malloc");
	memset(split, 0x6d, split_size);
	free(split);

	second = malloc(second_size);
	if (!second)
		test_perror("large malloc again");
	memset(second, 0x7e, second_size);
	free(second);

	for (size_t i = 0; i < small_allocation_count; i++) {
		small[i] = malloc(small_size);
		if (!small[i])
			test_perror("small malloc from dirty map storage");
		memset(small[i], (unsigned char)i, small_size);
	}
	for (size_t i = 0; i < small_allocation_count; i++) {
		check_bytes(small[i], small_size, (unsigned char)i);
		free(small[i]);
	}
	check_bytes(first, first_size, 0x5a);
	free(first);
	test_pass();
}
