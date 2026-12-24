#define _GNU_SOURCE
#include "test.h"

#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <sys/wait.h>

// A private clone() is refused while another task runs in the caller's memory.
// A thread that was joined, or a vfork child that has exited or started its
// program, no longer does, even if the kernel is still taking it down.

enum { rounds = 200, stack_size = 64 * 1024 };

static char vfork_stack[stack_size] __attribute__((aligned(16)));
static char child_stack[stack_size] __attribute__((aligned(16)));

static void *thread(void *unused)
{
	return unused;
}

static int exits(void *unused)
{
	(void)unused;
	return 0;
}

static int execs(void *unused)
{
	char *argv[] = { "/init", "--child", NULL };

	(void)unused;
	execve(argv[0], argv, NULL);
	return 1;
}

static void reap(pid_t pid)
{
	int status;

	if (waitpid(pid, &status, 0) != pid)
		test_perror("waitpid");
	if (status)
		test_fail("a child failed");
}

static int refused(void)
{
	pid_t pid = clone(exits, child_stack + stack_size, SIGCHLD, NULL);

	if (pid == -1) {
		if (errno != EOPNOTSUPP)
			test_perror("private clone");
		return 1;
	}
	reap(pid);
	return 0;
}

static int after_vfork(int (*child)(void *))
{
	pid_t pid = clone(child, vfork_stack + stack_size, CLONE_VM | CLONE_VFORK | SIGCHLD, NULL);
	int result;

	if (pid == -1)
		test_perror("vfork clone");
	result = refused();
	reap(pid);
	return result;
}

int main(int argc, char **argv)
{
	int joined = 0, exited = 0, started = 0;

	if (argc == 2 && !strcmp(argv[1], "--child"))
		return 0;
	for (int i = 0; i < rounds; i++) {
		pthread_t id;

		if (pthread_create(&id, NULL, thread, NULL) || pthread_join(id, NULL))
			test_fail("start and join a thread");
		joined += refused();
		exited += after_vfork(exits);
		started += after_vfork(execs);
	}
	printf("private clones refused, of %d each: %d after a join, %d after a vfork child exited, %d after it started a program\n",
	       rounds, joined, exited, started);
	if (joined || exited || started)
		test_fail("a private clone was refused with no other task in the memory");
	test_pass();
}
