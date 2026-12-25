#include "test.h"
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <time.h>
/* ns per malloc+free pair, one and four threads, several live slots each. */
static size_t size; static int rounds; static pthread_barrier_t gate;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
static void *work(void *arg) {
	void *slot[16] = { 0 }; uint32_t seed = (uintptr_t)arg * 7919 + 1;
	pthread_barrier_wait(&gate);
	for (int i = 0; i < rounds; i++) {
		seed = seed * 1103515245u + 12345u;
		int s = (seed >> 16) & 15;
		free(slot[s]);
		slot[s] = malloc(size + ((seed >> 20) & 15) * (size / 32));
		if (!slot[s]) test_perror("malloc");
		*(volatile char *)slot[s] = 1;
	}
	for (int s = 0; s < 16; s++) free(slot[s]);
	pthread_barrier_wait(&gate);
	return 0;
}
int main(void) {
	static const size_t sizes[] = { 16, 256, 4096, 32768, 131072, 1048576 };
	static const int counts[] = { 200000, 200000, 60000, 20000, 6000, 1000 };
	for (int threads = 1; threads <= 4; threads *= 4)
		for (int k = 0; k < 6; k++) {
			double best = 1e30;
			size = sizes[k]; rounds = counts[k];
			for (int rep = 0; rep < 7; rep++) {
				pthread_t t[4];
				pthread_barrier_init(&gate, 0, threads + 1);
				for (long i = 0; i < threads; i++) if (pthread_create(&t[i], 0, work, (void *)i)) test_fail("pthread_create");
				pthread_barrier_wait(&gate); double a = now();
				pthread_barrier_wait(&gate); double b = now();
				for (int i = 0; i < threads; i++) pthread_join(t[i], 0);
				if (b - a < best) best = b - a;
			}
			printf("BENCH threads=%d size=%zu ns=%.0f\n", threads, size, best / rounds / threads);
			fflush(stdout);
		}
	/* How much a program can hold, in small and in large pieces. */
	size_t small = 0, large = 0; void *list = 0, *p;
	while ((p = malloc(1000))) { *(void **)p = list; list = p; small++; }
	for (; list; list = p) { p = *(void **)list; free(list); }
	while ((p = malloc(200000))) { *(void **)p = list; list = p; large++; }
	printf("CAPACITY small=%zu KiB large=%zu KiB\n", small * 1000 / 1024, large * 200000 / 1024);
	test_pass();
}
