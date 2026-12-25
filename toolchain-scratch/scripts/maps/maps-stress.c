#include "test.h"
#include <errno.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <unistd.h>
/* Large and page-sized regions from several threads, while another moves the break. */
static _Atomic int stop;
static void *breaker(void *arg) {
	(void)arg;
	for (int i = 0; i < 1500 && !stop; i++) { char *p = sbrk(i % 97 + 1); if (p == (void *)-1) test_perror("sbrk"); *p = 0x55; sched_yield(); }
	return 0;
}
static void *work(void *arg) {
	uint32_t seed = (uintptr_t)arg + 11; unsigned char *b[12] = { 0 }; size_t n[12] = { 0 };
	for (int step = 0; step < 6000; step++) {
		seed = seed * 1103515245u + 12345u; int i = (seed >> 8) % 12; size_t len = 1 + (seed >> 12) % (step % 3 ? 400000 : 70000);
		int act = (seed >> 5) & 7;
		if (n[i] && (b[i][0] != (unsigned char)i || b[i][n[i] - 1] != (unsigned char)i)) test_fail("a region was overwritten");
		errno = 77;
		if (act < 2) { free(b[i]); b[i] = 0; n[i] = 0; if (errno != 77) test_fail("free changed errno"); continue; }
		if (act < 5) { free(b[i]); b[i] = calloc(1, len); if (!b[i]) test_perror("calloc");
			for (size_t j = 0; j < len; j++) if (b[i][j]) test_fail("calloc returned dirty memory");
			for (size_t j = 0; j < len; j += 509) b[i][j] = 0xff; }
		else { b[i] = realloc(b[i], len); if (!b[i]) test_perror("realloc"); }
		b[i][0] = b[i][len - 1] = i; n[i] = len;
	}
	for (int i = 0; i < 12; i++) free(b[i]);
	return 0;
}
int main(void) {
	pthread_t t[4], br;
	/* The last partial page: write every byte malloc says is usable. */
	for (size_t len = 131052; len < 131052 + 4200; len += 7) {
		unsigned char *a = malloc(len), *z = malloc(len);
		if (!a || !z) test_perror("malloc");
		for (size_t j = 0; j < len; j++) a[j] = 0xaa;
		for (size_t j = 0; j < len; j++) z[j] = 0xbb;
		if (a[len - 1] != 0xaa || a[0] != 0xaa) test_fail("neighbouring regions overlap");
		free(a); free(z);
	}
	if (pthread_create(&br, 0, breaker, 0)) test_fail("pthread_create");
	for (long i = 0; i < 4; i++) if (pthread_create(&t[i], 0, work, (void *)i)) test_fail("pthread_create");
	for (int i = 0; i < 4; i++) pthread_join(t[i], 0);
	stop = 1; pthread_join(br, 0);
	/* Failure: ENOMEM, and everything is usable again afterwards. */
	void *list = 0, *p; size_t first = 0, again = 0;
	errno = 0; while ((p = malloc(1 << 20))) { *(void **)p = list; list = p; first++; }
	if (errno != ENOMEM) test_fail("no ENOMEM");
	for (; list; list = p) { p = *(void **)list; free(list); }
	while ((p = malloc(1 << 20))) { *(void **)p = list; list = p; again++; }
	printf("REUSE first=%zu again=%zu\n", first, again);
	if (again < first) test_fail("memory was lost after running out");
	test_pass();
}
