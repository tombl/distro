// A thread that starts another thread and exits at once, many times over.
// Each inner thread must still run, though the thread that started it, and
// that thread's worker, are gone by then.
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>

#define ROUNDS 20

static pthread_t inner;

static void *inner_main(void *arg)
{
	return arg;
}

static void *outer_main(void *arg)
{
	if (pthread_create(&inner, NULL, inner_main, arg) != 0) {
		perror("pthread_create inner");
		exit(1);
	}
	return NULL;
}

int main(void)
{
	for (int round = 0; round < ROUNDS; round++) {
		pthread_t outer;
		void *result;

		if (pthread_create(&outer, NULL, outer_main, &outer) != 0) {
			perror("pthread_create outer");
			return 1;
		}
		pthread_join(outer, NULL);
		pthread_join(inner, &result);
		if (result != &outer) {
			fprintf(stderr, "round %d: inner thread returned %p\n", round, result);
			return 1;
		}
	}
	puts("ok");
	return 0;
}
