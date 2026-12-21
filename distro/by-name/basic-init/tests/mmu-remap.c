#define _GNU_SOURCE
#include "test.h"

#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>

static _Atomic uint32_t *window;
static _Atomic int stop;
enum { WRITERS = 2 };
static _Atomic unsigned progress[WRITERS];

static void *writer(void *arg)
{
	uintptr_t id = (uintptr_t)arg;

	/* Deliberately no syscalls. A shootdown needs a poll or a real fault. */
	while (!atomic_load(&stop)) {
		atomic_store(&window[id], 0x55555555);
		atomic_fetch_add(&progress[id], 1);
	}
	return NULL;
}

int main(void)
{
	int fd = memfd_create("aliases", 0);
	const size_t page = sysconf(_SC_PAGESIZE);
	const int rw = PROT_READ | PROT_WRITE;
	_Atomic uint32_t *view[2];
	pthread_t threads[WRITERS];

	if (fd == -1 || ftruncate(fd, 2 * page)) test_perror("memfd");
	for (int i = 0; i < 2; i++) {
		view[i] = mmap(NULL, page, rw, MAP_SHARED, fd, i * page);
		if (view[i] == MAP_FAILED) test_perror("map alias");
	}
	window = mmap(NULL, page, rw, MAP_SHARED, fd, 0);
	if (window == MAP_FAILED) test_perror("map writer");
	for (uintptr_t id = 0; id < WRITERS; id++) {
		if (pthread_create(&threads[id], NULL, writer, (void *)id))
			test_fail("pthread_create");
		while (!atomic_load(&progress[id])) sched_yield();
	}

	for (int i = 1; i <= 256; i++) {
		_Atomic uint32_t *retired = view[!(i & 1)];
		_Atomic uint32_t *live = view[i & 1];
		if (mmap(window, page, rw, MAP_FIXED | MAP_SHARED, fd, (i & 1) * page) != window)
			test_perror("replace alias");
		/* Mark the retired frame before waiting for either Worker.
		 * Each keeps writing a different word through the same VA. */
		for (int id = 0; id < WRITERS; id++)
			atomic_store(&retired[id], i);
		for (int id = 0; id < WRITERS; id++) {
			unsigned start = atomic_load(&progress[id]);
			while (atomic_load(&progress[id]) - start < 512) sched_yield();
			if (atomic_load(&retired[id]) != (unsigned)i ||
			    atomic_load(&live[id]) != 0x55555555)
				test_fail("write through a retired translation");
		}
	}

	atomic_store(&stop, 1);
	for (int id = 0; id < WRITERS; id++)
		if (pthread_join(threads[id], NULL)) test_fail("pthread_join");
	test_pass();
}
