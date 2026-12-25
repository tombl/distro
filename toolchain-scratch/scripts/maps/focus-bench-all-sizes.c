#include "test.h"
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <time.h>
static size_t size; static int rounds; static pthread_barrier_t gate;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
static int cmp(const void *a, const void *b) { double x = *(double *)a, y = *(double *)b; return (x > y) - (x < y); }
static void *work(void *arg) {
	void *slot[16] = { 0 }; uint32_t seed = (uintptr_t)arg * 7919 + 1;
	pthread_barrier_wait(&gate);
	for (int i = 0; i < rounds; i++) { seed = seed * 1103515245u + 12345u; int s = (seed >> 16) & 15; free(slot[s]);
		slot[s] = malloc(size + ((seed >> 20) & 15) * (size / 32)); if (!slot[s]) test_perror("malloc"); *(volatile char *)slot[s] = 1; }
	for (int s = 0; s < 16; s++) free(slot[s]);
	pthread_barrier_wait(&gate); return 0;
}
int main(void) {
	static const size_t sizes[] = { 16, 4096, 32768, 65536 }; static const int counts[] = { 200000, 100000, 60000, 30000 };
	for (int threads = 1; threads <= 4; threads *= 2) for (int k = 0; k < 4; k++) {
		double v[31]; size = sizes[k]; rounds = counts[k];
		for (int r = 0; r < 31; r++) { pthread_t t[4]; pthread_barrier_init(&gate, 0, threads + 1);
			for (long i = 0; i < threads; i++) if (pthread_create(&t[i], 0, work, (void *)i)) test_fail("pthread_create");
			pthread_barrier_wait(&gate); double a = now(); pthread_barrier_wait(&gate); v[r] = (now() - a) / rounds / threads;
			for (int i = 0; i < threads; i++) pthread_join(t[i], 0); }
		qsort(v, 31, sizeof *v, cmp);
		printf("BENCH threads=%d size=%zu ns=%.1f\n", threads, size, v[15]); fflush(stdout);
	}
	test_pass();
}
