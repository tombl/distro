#define _GNU_SOURCE

#include "test.h"

#include <pthread.h>
#include <stdatomic.h>
#include <unistd.h>

/*
 * Grows the program's memory a page at a time while threads that share it
 * end, more of them at once than the machine keeps workers for. WebKit's web
 * process can crash when one worker grows a shared memory while another
 * destroys its instance of the program.
 */
enum {
	page_bytes = 65536,
	pages = 3000,
	batch = 12,
};

static atomic_int grown;
static atomic_int ended;

static void *end(void *argument)
{
	atomic_fetch_add(&ended, 1);
	return argument;
}

static void *spawn(void *argument)
{
	while (!atomic_load(&grown)) {
		pthread_t threads[batch];

		for (int i = 0; i < batch; i++)
			if (pthread_create(&threads[i], NULL, end, NULL))
				test_fail("create a thread that ends");
		for (int i = 0; i < batch; i++)
			if (pthread_join(threads[i], NULL))
				test_fail("join a thread that ended");
	}
	return argument;
}

int main(void)
{
	pthread_t spawner;

	if (pthread_create(&spawner, NULL, spawn, NULL))
		test_fail("create the spawning thread");
	for (int i = 0; i < pages; i++) {
		if (sbrk(page_bytes) == (void *)-1)
			test_perror("grow memory");
		usleep(1000);
	}
	atomic_store(&grown, 1);
	if (pthread_join(spawner, NULL))
		test_fail("join the spawning thread");
	printf("grow-while-threads-end threads=%d\n", atomic_load(&ended));
	test_pass();
}
