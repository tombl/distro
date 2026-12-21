#define _GNU_SOURCE
#include "test.h"

#include <linux/futex.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static int word;
static int ready_pipe[2];
static int release_pipe[2];

static void *waiter(void *unused)
{
	(void)unused;
	/* Loop, so that a spurious return cannot end the thread early. */
	while (__atomic_load_n(&word, __ATOMIC_SEQ_CST) == 42)
		if (syscall(SYS_futex, &word, FUTEX_WAIT_PRIVATE, 42, NULL) == -1 &&
		    errno != EAGAIN && errno != EINTR)
			test_perror("futex wait");
	return NULL;
}

static int child(void *shared)
{
	pthread_t thread;
	struct timespec start, now;
	uintptr_t address = (uintptr_t)&word;
	char byte;
	long moved;

	word = 42;
	if (pthread_create(&thread, NULL, waiter, NULL))
		test_fail("create futex waiter");
	if (clock_gettime(CLOCK_MONOTONIC, &start))
		test_perror("clock_gettime");
	/* Requeue onto the same word to observe a queued waiter without waking
	 * it. Moving to another address would lose readiness if WAIT restarted
	 * on its original address after a signal or spurious kernel wake. */
	do {
		moved = syscall(SYS_futex, &word, FUTEX_CMP_REQUEUE_PRIVATE,
				0, 1, &word, 42);
		if (moved == -1)
			test_perror("requeue futex waiter");
		if (clock_gettime(CLOCK_MONOTONIC, &now))
			test_perror("clock_gettime");
		if (!moved && now.tv_sec - start.tv_sec >= 10)
			test_fail("futex waiter did not queue");
		sched_yield();
	} while (!moved);
	if (write(ready_pipe[1], &address, sizeof(address)) != sizeof(address))
		test_perror("report queued futex address");
	if (read(release_pipe[0], &byte, 1) != 1)
		test_perror("wait for parent probe");
	/* The waiter can only leave once the word changes and it is woken,
	 * so the join shows that a wake within this mm still reaches it.
	 * The VM watchdog bounds a lost wake. */
	__atomic_store_n(&word, 0, __ATOMIC_SEQ_CST);
	if (syscall(SYS_futex, &word, FUTEX_WAKE_PRIVATE, 1) == -1)
		test_perror("same-mm wake");
	if (pthread_join(thread, NULL))
		test_fail("join futex waiter");
	/* Wait on the child's alias until the parent wakes it through its own. */
	if (write(ready_pipe[1], &byte, 1) != 1)
		test_perror("report shared futex readiness");
	while (syscall(SYS_futex, shared, FUTEX_WAIT, 0, NULL) == -1)
		if (errno != EINTR)
			test_perror("wait on shared file");
	return 0;
}

static void wake_shared(int *alias)
{
	struct timespec start, now;
	char byte;

	if (read(ready_pipe[0], &byte, 1) != 1)
		test_perror("wait for shared futex");
	if (clock_gettime(CLOCK_MONOTONIC, &start))
		test_perror("clock_gettime");
	for (;;) {
		long woken = syscall(SYS_futex, alias, FUTEX_WAKE, 1);

		if (woken == 1)
			return;
		if (woken == -1)
			test_perror("wake shared futex");
		if (clock_gettime(CLOCK_MONOTONIC, &now))
			test_perror("clock_gettime");
		if (now.tv_sec - start.tv_sec >= 10)
			test_fail("shared futex wake missed the child's alias");
		sched_yield();
	}
}

int main(void)
{
	const size_t stack_size = 64 * 1024;
	char *stack = malloc(stack_size);
	uintptr_t address;
	pid_t pid;
	int status;
	char byte = 1;
	size_t page = getpagesize();
	int *shared, *alias;
	int fd = memfd_create("shared-futex", 0);

	if (fd == -1 || ftruncate(fd, page))
		test_perror("create shared futex file");
	shared = mmap(NULL, page, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
	alias = mmap(NULL, page, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
	if (shared == MAP_FAILED || alias == MAP_FAILED)
		test_perror("map shared futex file");
	close(fd);
	if (!stack)
		test_perror("malloc");
	if (pipe(ready_pipe) || pipe(release_pipe))
		test_perror("pipe");
	/* No CLONE_VM: the same address in two independent address spaces. */
	pid = clone(child, stack + stack_size, SIGCHLD, shared);
	if (pid == -1)
		test_perror("clone without CLONE_VM");
	if (read(ready_pipe[0], &address, sizeof(address)) != sizeof(address))
		test_perror("read queued futex address");
	if (address != (uintptr_t)&word || word != 0)
		test_fail("expected identical addresses in separate address spaces");
	/* Assert the wake count, not whether WAIT returned spuriously. */
	if (syscall(SYS_futex, &word, FUTEX_WAKE_PRIVATE, 1) != 0)
		test_fail("private futex wake crossed into another mm");
	if (write(release_pipe[1], &byte, 1) != 1)
		test_perror("release child");
	wake_shared(alias);
	if (waitpid(pid, &status, 0) == -1)
		test_perror("waitpid");
	if (!WIFEXITED(status) || WEXITSTATUS(status))
		test_fail("futex child failed");
	free(stack);
	test_pass();
}
