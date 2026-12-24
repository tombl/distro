#include "test.h"

#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>

#define MIB (1 << 20)
#define THREADS 4
#define BUFFERS 8

static uint32_t next(uint32_t *seed)
{
	*seed = *seed * 1103515245u + 12345u;
	return *seed >> 8;
}

/* One word in each 2 KiB says where it belongs. */
static void mark(uint32_t *words, size_t from, size_t to, uint32_t tag)
{
	for (size_t i = (from + 511) & ~(size_t)511; i < to; i += 512)
		words[i] = tag ^ i;
}

static void check(const uint32_t *words, size_t count, uint32_t tag)
{
	for (size_t i = 0; i < count; i += 512)
		if (words[i] != (tag ^ i))
			test_fail("realloc lost the contents of a buffer");
}

/* Resizes, frees and clears buffers on both sides of malloc's mmap threshold. */
static void *resize(void *arg)
{
	uint32_t seed = (uintptr_t)arg + 1, tag[BUFFERS];
	uint32_t *buffer[BUFFERS] = { 0 };
	size_t count[BUFFERS] = { 0 };

	for (int step = 0; step < 3000; step++) {
		int i = next(&seed) % BUFFERS;
		size_t size = 1 + next(&seed) % (next(&seed) % 4 ? 300000 : 40000);
		int action = next(&seed) % 8;

		if (action == 0) {
			free(buffer[i]);
			buffer[i] = NULL;
			count[i] = 0;
			continue;
		}
		if (action == 1) {
			free(buffer[i]);
			buffer[i] = calloc(size, sizeof(uint32_t));
			if (!buffer[i])
				test_perror("calloc");
			for (size_t j = 0; j < size; j++)
				if (buffer[i][j])
					test_fail("calloc returned dirty memory");
			count[i] = 0;
		} else {
			buffer[i] = realloc(buffer[i], size * sizeof(uint32_t));
			if (!buffer[i])
				test_perror("realloc");
		}
		if (!count[i])
			tag[i] = next(&seed);
		check(buffer[i], count[i] < size ? count[i] : size, tag[i]);
		mark(buffer[i], count[i], size, tag[i]);
		count[i] = size;
	}
	for (int i = 0; i < BUFFERS; i++)
		free(buffer[i]);
	return NULL;
}

int main(void)
{
	pthread_t threads[THREADS];
	uint32_t *buffer = NULL;
	size_t size;

	/*
	 * A program may use 256 MiB. While realloc moved a buffer that grew, the
	 * old and the new one had to fit together, and it stopped at 80 MiB.
	 */
	for (size = MIB; size <= 200 * MIB; size += MIB) {
		buffer = realloc(buffer, size);
		if (!buffer)
			test_perror("a buffer did not grow to 200 MiB");
		mark(buffer, (size - MIB) / 4, size / 4, 1);
	}
	check(buffer, 200 * MIB / 4, 1);
	free(buffer);

	resize((void *)THREADS);
	for (uintptr_t i = 0; i < THREADS; i++)
		if (pthread_create(&threads[i], NULL, resize, (void *)i) != 0)
			test_fail("pthread_create failed");
	for (int i = 0; i < THREADS; i++)
		if (pthread_join(threads[i], NULL) != 0)
			test_fail("pthread_join failed");

	test_pass();
}
