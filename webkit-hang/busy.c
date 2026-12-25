// Reproducers for programs that compute without system calls.
#define _GNU_SOURCE
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <sys/resource.h>
#include <unistd.h>

static volatile unsigned long spins;
static atomic_int turn, flag;
static int threads, rounds;

static double now(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}

// OCaml's case: threads take turns, and each waits for its own in a loop.
static void *take_turns(void *arg)
{
	int me = (int)(long)arg;
	for (int i = 0; i < rounds; i++) {
		while (atomic_load(&turn) != me)
			;
		atomic_store(&turn, (me + 1) % threads);
	}
	return NULL;
}

static void *release(void *arg)
{
	(void)arg;
	usleep(20000);
	atomic_store(&flag, 1);
	return NULL;
}

// The same as OCaml's threads do it: they share one lock, which the spinning
// one gives up only after a tick thread has asked for it.
static pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t is_free = PTHREAD_COND_INITIALIZER;
static int held, waiters, owner = -1;
static atomic_int tick_asked;

static void acquire(int me)
{
	pthread_mutex_lock(&m);
	while (held) { waiters++; pthread_cond_wait(&is_free, &m); waiters--; }
	held = 1; owner = me;
	pthread_cond_broadcast(&is_free);
	pthread_mutex_unlock(&m);
}
static void drop(void)
{
	pthread_mutex_lock(&m); held = 0; pthread_cond_broadcast(&is_free); pthread_mutex_unlock(&m);
}
static void yield_lock(int me)
{
	pthread_mutex_lock(&m);
	if (waiters) {
		held = 0;
		pthread_cond_broadcast(&is_free);
		while (owner == me) pthread_cond_wait(&is_free, &m); // someone else first
		while (held) { waiters++; pthread_cond_wait(&is_free, &m); waiters--; }
		held = 1; owner = me;
		pthread_cond_broadcast(&is_free);
	}
	pthread_mutex_unlock(&m);
}
static void *ticker(void *arg)
{
	(void)arg;
	for (;;) { usleep(50000); atomic_store(&tick_asked, 1); }
}
static void *domain_thread(void *arg)
{
	int me = (int)(long)arg;
	acquire(me);
	for (int i = 0; i < rounds; i++) {
		while (atomic_load(&turn) != me)
			if (atomic_load(&tick_asked)) { atomic_store(&tick_asked, 0); yield_lock(me); }
		atomic_store(&turn, (me + 1) % 2);
	}
	owner = -1;
	drop();
	return NULL;
}

// Two threads that compute, on two cpus: when does each start and stop?
static double t0, span[2][2];
static int cpus[2][2];
static struct rusage use[2];
static void *compute(void *arg)
{
	int me = (int)(long)arg;
	unsigned long x = 1;
	cpus[me][0] = sched_getcpu();
	span[me][0] = now() - t0;
	for (unsigned long i = 0; i < 4000000000ul; i++) x = x * 1103515245 + 12345;
	spins = x;
	span[me][1] = now() - t0;
	getrusage(RUSAGE_THREAD, &use[me]);
	cpus[me][1] = sched_getcpu();
	return NULL;
}

// As first measured: nothing between the thread's start and its loop.
static void *compute0(void *arg)
{
	int me = (int)(long)arg;
	unsigned long x = 1;
	span[me][0] = now() - t0;
	for (unsigned long i = 0; i < 4000000000ul; i++) x = x * 1103515245 + 12345;
	spins = x;
	span[me][1] = now() - t0;
	return NULL;
}

static void on_term(int sig) { (void)sig; write(1, "handler\n", 8); _exit(9); }

int main(int argc, char **argv)
{
	const char *mode = argc > 1 ? argv[1] : "loop";

	setvbuf(stdout, NULL, _IOLBF, 0);
	if (!strcmp(mode, "turns")) {
		threads = atoi(argv[2]);
		rounds = atoi(argv[3]);
		pthread_t t[16];
		double start = now();
		for (long i = 0; i < threads; i++)
			if (pthread_create(&t[i], NULL, take_turns, (void *)i)) abort();
		for (int i = 0; i < threads; i++) pthread_join(t[i], NULL);
		printf("%d threads, %d rounds: %.0f ms\n", threads, rounds, now() - start);
		return 0;
	}
	if (!strcmp(mode, "domain")) {
		pthread_t t[2], k;
		double start = now();
		rounds = atoi(argv[2]);
		pthread_create(&k, NULL, ticker, NULL);
		for (long i = 0; i < 2; i++) pthread_create(&t[i], NULL, domain_thread, (void *)i);
		for (int i = 0; i < 2; i++) pthread_join(t[i], NULL);
		printf("domain, %d rounds: %.0f ms\n", rounds, now() - start);
		return 0;
	}
	if (!strcmp(mode, "single")) {
		t0 = now(); compute(0);
		printf("all %.0f single switches %ld+%ld\n", now() - t0, use[0].ru_nvcsw, use[0].ru_nivcsw);
		return 0;
	}
	if (!strcmp(mode, "pair0")) {
		pthread_t t;
		t0 = now();
		pthread_create(&t, NULL, compute0, (void *)1);
		compute0(0);
		pthread_join(t, NULL);
		printf("all %.0f  main %.0f-%.0f  thread %.0f-%.0f\n", now() - t0, span[0][0], span[0][1], span[1][0], span[1][1]);
		return 0;
	}
	if (!strcmp(mode, "pair")) {
		for (int i = 0; i < atoi(argv[2]); i++) {
			pthread_t t;
			t0 = now();
			pthread_create(&t, NULL, compute, (void *)1);
			compute(0);
			pthread_join(t, NULL);
			printf("all %.0f  main %.0f-%.0f cpu %d-%d switches %ld+%ld thread %.0f-%.0f cpu %d-%d switches %ld+%ld\n", now() - t0, span[0][0], span[0][1], cpus[0][0], cpus[0][1], use[0].ru_nvcsw, use[0].ru_nivcsw, span[1][0], span[1][1], cpus[1][0], cpus[1][1], use[1].ru_nvcsw, use[1].ru_nivcsw);
		}
		return 0;
	}
	// Threads spin for a flag that a sleeping thread sets.
	if (!strcmp(mode, "flag")) {
		pthread_t t;
		double start = now();
		pthread_create(&t, NULL, release, NULL);
		while (!atomic_load(&flag)) spins++;
		pthread_join(t, NULL);
		printf("flag after %.0f ms\n", now() - start);
		return 0;
	}
	if (!strcmp(mode, "handler")) signal(SIGTERM, on_term);
	if (!strcmp(mode, "count")) { // a fixed amount of work, timed
		unsigned long n = strtoul(argv[2], NULL, 10);
		double start = now();
		for (unsigned long i = 0; i < n; i++) spins++;
		printf("%.1f\n", now() - start);
		return 0;
	}
	for (;;) spins++;
}
