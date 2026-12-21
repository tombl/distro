#define _GNU_SOURCE
#include "test.h"

#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <sys/wait.h>

static _Atomic int worker_ready;
static _Atomic int worker_done;
static _Atomic int value;

static void *worker(void *unused)
{
	(void)unused;
	atomic_store(&value, 17);
	atomic_store(&worker_ready, 1);
	while (!atomic_load(&worker_done))
		sched_yield();
	if (atomic_load(&value) != 17)
		return "child changed a sibling's memory";
	return NULL;
}

static int child(void *unused)
{
	(void)unused;
	return atomic_exchange(&value, 29) == 17 ? 0 : 1;
}

int main(void)
{
	const size_t stack_size = 64 * 1024;
	char *stack = malloc(stack_size);
	pthread_t thread;
	void *result;
	pid_t pid;
	int status;

	if (!stack)
		test_perror("malloc");
	if (pthread_create(&thread, NULL, worker, NULL) != 0)
		test_fail("pthread_create failed");
	while (!atomic_load(&worker_ready))
		sched_yield();

	pid = clone(child, stack + stack_size, SIGCHLD, NULL);
	if (pid == -1)
		test_perror("private clone from a multithreaded process");
	if (waitpid(pid, &status, 0) != pid)
		test_perror("waitpid");
	if (!WIFEXITED(status) || WEXITSTATUS(status))
		test_fail("child did not inherit the sibling's write");

	atomic_store(&worker_done, 1);
	if (pthread_join(thread, &result) != 0)
		test_fail("pthread_join failed");
	if (result)
		test_fail(result);

	free(stack);
	test_pass();
}
