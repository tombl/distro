#include "test.h"
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <time.h>
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static int moves;
static void grow(size_t to, size_t step) {
	char *p = 0, *q;
	for (size_t n = step; n <= to; n += step) { q = realloc(p, n); if (!q) test_perror("realloc"); moves += q != p; p = q; p[n - 1] = 1; }
	free(p);
}
static void *worker(void *a) { (void)a; for (int i = 0; i < 40; i++) grow(4 << 20, 32768); return 0; }
#define BEST(name, reps, body) do { double best = 1e30; for (int r = 0; r < reps; r++) { double a = now(); body; double b = now() - a; if (b < best) best = b; } printf("BENCH threads=0 size=%s ms=%.2f\n", name, best); } while (0)
int main(void) {
	moves = 0; BEST("grow-32M-by-8K", 5, grow(32 << 20, 8192)); printf("MOVES %d in 5 runs\n", moves);
	BEST("four-buffers-in-turn-2M", 5, ({ char *p[4] = { 0 }; for (size_t n = 8192; n <= 2 << 20; n += 8192) for (int i = 0; i < 4; i++) if (!(p[i] = realloc(p[i], n))) test_perror("realloc"); for (int i = 0; i < 4; i++) free(p[i]); }));
	BEST("double-to-16M-x20", 5, ({ for (int i = 0; i < 20; i++) { char *p = 0; for (size_t n = 4096; n <= 16 << 20; n *= 2) { p = realloc(p, n); if (!p) test_perror("realloc"); p[n - 1] = 1; } free(p); } }));
	BEST("small-realloc-x100000", 5, ({ char *p = 0; for (int i = 0; i < 100000; i++) if (!(p = realloc(p, 16 + i % 4000))) test_perror("realloc"); free(p); }));
	BEST("four-threads-grow-4M", 5, ({ pthread_t t[4]; for (int i = 0; i < 4; i++) pthread_create(&t[i], 0, worker, 0); for (int i = 0; i < 4; i++) pthread_join(t[i], 0); }));
	size_t n; char *p = 0; for (n = 1 << 20; ; n += 1 << 20) { char *q = realloc(p, n); if (!q) break; p = q; }
	printf("CAPACITY grown-by-1M=%zu MiB\n", (n >> 20) - 1);
	test_pass();
}
