#define _DEFAULT_SOURCE
#include "test.h"

#include <stdint.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <unistd.h>

extern void *__malloc_alloc_meta(void);

int main(void)
{
	const size_t page_size = getpagesize();
	const size_t large_allocation = 2 * page_size;
	/* mallocng maps the payload plus framing, rounded up by the kernel. */
	const size_t payload_mapping = 3 * page_size;
	size_t first_reserve = 0;
	size_t reserve_interval = 0;
	void *before, *after;
	/* Force an actual libc call even when only failure and errno matter. */
	void *(*volatile allocate)(size_t) = malloc;
	void *allocation;

	/* Measure and exhaust one complete allocator metadata reserve. */
	for (size_t i = 1; !reserve_interval; i++) {
		if (i > page_size)
			test_fail("no new malloc metadata reserve");
		before = sbrk(0);
		if (!__malloc_alloc_meta())
			test_fail("metadata allocation failed during setup");
		after = sbrk(0);
		size_t growth = (uintptr_t)after - (uintptr_t)before;
		if (growth) {
			if (first_reserve)
				reserve_interval = i - first_reserve;
			else
				first_reserve = i;
		}
	}
	for (size_t i = 1; i < reserve_interval; i++) {
		if (!__malloc_alloc_meta())
			test_fail("metadata allocation failed during exhaustion");
	}

	/* Leave room for the payload, but not the next metadata reserve. */
	test_limit_address_space(payload_mapping);
	errno = 0;
	allocation = allocate(large_allocation);
	if (allocation != NULL)
		test_fail("low-memory malloc unexpectedly succeeded");
	if (errno != ENOMEM)
		test_fail("failed malloc did not report ENOMEM");
	/* A payload left mapped on the error path would exhaust the limit. */
	allocation = mmap(NULL, payload_mapping, PROT_READ | PROT_WRITE,
			  MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	if (allocation == MAP_FAILED)
		test_perror("failed malloc leaked its payload mapping");
	test_pass();
}
