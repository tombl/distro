#define _GNU_SOURCE
#include "test.h"

#include <errno.h>
#include <pthread.h>
#include <semaphore.h>
#include <stdio.h>
#include <string.h>
#include <sys/mount.h>
#include <unistd.h>

static int pipefd[2];
static int tid;
static int cleaned;
static pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t cond = PTHREAD_COND_INITIALIZER;
static sem_t semaphore;

static void clean(void *unused)
{
	(void)unused;
	cleaned = 1;
}

/* Returns once the kernel says the thread is asleep. */
static void wait_until_blocked(void)
{
	char path[64], stat[256], *state;

	for (;;) {
		int id = __atomic_load_n(&tid, __ATOMIC_SEQ_CST);

		if (id) {
			FILE *file;

			snprintf(path, sizeof(path), "/proc/self/task/%d/stat", id);
			file = fopen(path, "r");
			if (!file)
				test_perror(path);
			if (!fgets(stat, sizeof(stat), file))
				test_fail("the thread has no state");
			fclose(file);
			state = strrchr(stat, ')');
			if (state && state[2] == 'S')
				return;
		}
		usleep(1000);
	}
}

static void *in_read(void *unused)
{
	char byte;

	(void)unused;
	pthread_cleanup_push(clean, NULL);
	tid = gettid();
	read(pipefd[0], &byte, 1);
	pthread_cleanup_pop(0);
	return NULL;
}

static void *in_cond_wait(void *unused)
{
	(void)unused;
	pthread_mutex_lock(&mutex);
	pthread_cleanup_push(clean, NULL);
	tid = gettid();
	for (;;)
		pthread_cond_wait(&cond, &mutex);
	pthread_cleanup_pop(0);
}

static void *in_sem_wait(void *unused)
{
	(void)unused;
	pthread_cleanup_push(clean, NULL);
	tid = gettid();
	while (sem_wait(&semaphore))
		;
	pthread_cleanup_pop(0);
	return NULL;
}

static void *in_sleep(void *unused)
{
	(void)unused;
	pthread_cleanup_push(clean, NULL);
	tid = gettid();
	for (;;)
		sleep(1000);
	pthread_cleanup_pop(0);
}

/* Must get its byte, and then stop at the next cancellation point. */
static void *disabled(void *unused)
{
	char byte;

	(void)unused;
	pthread_setcancelstate(PTHREAD_CANCEL_DISABLE, NULL);
	tid = gettid();
	if (read(pipefd[0], &byte, 1) != 1)
		test_perror("cancelling interrupted a read with cancellation disabled");
	pthread_cleanup_push(clean, NULL);
	pthread_setcancelstate(PTHREAD_CANCEL_ENABLE, NULL);
	read(pipefd[0], &byte, 1);
	pthread_cleanup_pop(0);
	return NULL;
}

static void check(const char *name, void *(*body)(void *), int write_byte)
{
	pthread_t thread;
	void *result;

	tid = cleaned = 0;
	if (pthread_create(&thread, NULL, body, NULL))
		test_fail("pthread_create failed");
	wait_until_blocked();
	if (pthread_cancel(thread))
		test_fail("pthread_cancel failed");
	if (write_byte) {
		usleep(20000);
		if (write(pipefd[1], "x", 1) != 1)
			test_perror("write");
	}
	pthread_join(thread, &result);
	printf("%s: %s\n", name, result == PTHREAD_CANCELED ? "cancelled" : "returned");
	if (result != PTHREAD_CANCELED || !cleaned)
		test_fail(name);
}

int main(void)
{
	if (mount("proc", "/proc", "proc", 0, NULL) && errno != EBUSY)
		test_perror("mount /proc");
	if (pipe(pipefd) || sem_init(&semaphore, 0, 0))
		test_perror("setup");
	check("sleep", in_sleep, 0);
	check("disabled read", disabled, 1);
	check("sem_wait", in_sem_wait, 0);
	check("cond_wait", in_cond_wait, 0);
	check("read", in_read, 0);
	test_pass();
}
