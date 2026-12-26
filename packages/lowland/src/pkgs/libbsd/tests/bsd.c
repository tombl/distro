/* SPDX-License-Identifier: MIT */

/* Its strnvis() has the order of arguments that OpenBSD has. */
#define LIBBSD_OPENBSD_VIS

#include <bsd/libutil.h>
#include <bsd/stdlib.h>
#include <bsd/string.h>
#include <bsd/unistd.h>
#include <bsd/vis.h>
#include <errno.h>
#include <pthread.h>
#include <stdio.h>

#define THREADS 4
#define EACH 1000

static uint64_t numbers[THREADS * EACH];

static void *draw(void *first)
{
	uint64_t *number = first;

	for (int i = 0; i < EACH; i++)
		arc4random_buf(&number[i], sizeof(number[i]));
	return NULL;
}

static int compare(const void *a, const void *b)
{
	uint64_t x = *(const uint64_t *)a, y = *(const uint64_t *)b;

	return (x > y) - (x < y);
}

static void random_numbers(void)
{
	pthread_t threads[THREADS];
	int different = 1, seen[6] = { 0 };

	for (int i = 0; i < THREADS; i++)
		pthread_create(&threads[i], NULL, draw, &numbers[i * EACH]);
	for (int i = 0; i < THREADS; i++)
		pthread_join(threads[i], NULL);
	mergesort(numbers, THREADS * EACH, sizeof(numbers[0]), compare);
	for (int i = 1; i < THREADS * EACH; i++)
		different += numbers[i] != numbers[i - 1];
	printf("random: %d different numbers from %d threads\n", different, THREADS);

	for (int i = 0; i < 1000; i++)
		seen[arc4random_uniform(6)]++;
	printf("below 6:");
	for (int i = 0; i < 6; i++)
		if (seen[i])
			printf(" %d", i);
	putchar('\n');
}

int main(int argc, char **argv, char **envp)
{
	const char *error;
	char text[32];
	struct pidfh *file;
	pid_t other = 0;
	FILE *title;

	setproctitle_init(argc, argv, envp);
	random_numbers();

	printf("strtonum: %lld, ", strtonum("42", 1, 100, &error));
	strtonum("420", 1, 100, &error);
	printf("then %s\n", error);

	size_t length = strlcpy(text, "hello", 4);
	printf("strlcpy: %s, of %zu\n", text, length);

	humanize_number(text, 5, 1536LL << 20, "", HN_AUTOSCALE,
			HN_DECIMAL | HN_NOSPACE);
	printf("humanize: %s\n", text);

	strvis(text, "a b\n", VIS_SP | VIS_NL | VIS_CSTYLE);
	printf("vis: %s\n", text);

	/* A second open finds the first one's lock, and its process. */
	file = pidfile_open("/tmp/bsd.pid", 0600, NULL);
	if (!file || pidfile_write(file))
		return 1;
	if (pidfile_open("/tmp/bsd.pid", 0600, &other) || errno != EEXIST)
		return 1;
	printf("pid file: %s\n", other == getpid() ? "ours" : "wrong");
	pidfile_remove(file);

	setproctitle("waiting");
	title = fopen("/proc/self/cmdline", "r");
	if (!title || !fgets(text, sizeof(text), title))
		return 1;
	printf("title: %s\n", text);
	fclose(title);
	return 0;
}
