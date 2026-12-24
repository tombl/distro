#include "test.h"

#include <pthread.h>
#include <unistd.h>

/*
 * Grows the program's memory just after threads that share it have ended.
 * Their workers are still being destroyed then, and WebKit before Safari 27.3
 * can crash the page if a shared memory grows at that moment.
 *
 * How likely that is depends on the order in which a worker's objects are
 * destroyed, which depends on the size of the program's instance: it crashed
 * most often with 150 to 230 functions, and never with 138. The unused ones
 * here bring the program to about 230.
 */
#define UNUSED_(n) __attribute__((used)) void unused_##n(void) {}
#define UNUSED(n) UNUSED_(n)
#define ONE UNUSED(__COUNTER__)
#define TEN ONE ONE ONE ONE ONE ONE ONE ONE ONE ONE
TEN TEN TEN TEN TEN TEN TEN TEN TEN TEN

enum {
	page_bytes = 65536,
	rounds = 60,
	threads = 12,
	pages = 60,
};

static void *end(void *argument)
{
	return argument;
}

int main(void)
{
	for (int round = 0; round < rounds; round++) {
		pthread_t thread[threads];

		for (int i = 0; i < threads; i++)
			if (pthread_create(&thread[i], NULL, end, NULL))
				test_fail("create a thread");
		for (int i = 0; i < threads; i++)
			if (pthread_join(thread[i], NULL))
				test_fail("join a thread");
		for (int i = 0; i < pages; i++)
			if (sbrk(page_bytes) == (void *)-1)
				test_perror("grow memory");
	}
	test_pass();
}
