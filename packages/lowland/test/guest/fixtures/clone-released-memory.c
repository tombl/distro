// Clones without CLONE_VM as soon as the kernel says that another task has
// finished with this process's memory: a joined thread, a CLONE_VFORK child
// that exits, or one that execs. No other task uses the memory by then, so
// every clone must work.
#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

static char child_stack[64 * 1024];
static char vfork_stack[64 * 1024];

static void *thread_main(void *arg)
{
	return arg;
}

static int child_main(void *arg)
{
	(void)arg;
	return 0;
}

static pid_t release_by_join(void)
{
	pthread_t thread;

	if (pthread_create(&thread, NULL, thread_main, NULL) != 0 ||
	    pthread_join(thread, NULL) != 0)
		return -1;
	return 0;
}

static pid_t release_by_exit(void)
{
	return clone(child_main, vfork_stack + sizeof(vfork_stack),
		     CLONE_VM | CLONE_VFORK | SIGCHLD, NULL);
}

static int exec_main(void *arg)
{
	char *argv[] = { "/proc/self/exe", NULL };

	(void)arg;
	execve(argv[0], argv, argv + 1);
	_exit(1);
}

/* posix_spawn() would hide the race: it also waits for a pipe to close. */
static pid_t release_by_exec(void)
{
	return clone(exec_main, vfork_stack + sizeof(vfork_stack),
		     CLONE_VM | CLONE_VFORK | SIGCHLD, NULL);
}

int main(int argc, char **argv)
{
	pid_t (*release)(void);
	int rounds, failed = 0, error = 0;

	if (argc != 3)
		return 0;
	release = strcmp(argv[1], "join") == 0 ? release_by_join :
		  strcmp(argv[1], "exit") == 0 ? release_by_exit :
						 release_by_exec;
	rounds = atoi(argv[2]);

	for (int round = 0; round < rounds; round++) {
		pid_t released = release();
		pid_t pid;

		if (released == -1) {
			perror(argv[1]);
			return 1;
		}
		pid = clone(child_main, child_stack + sizeof(child_stack), SIGCHLD, NULL);
		if (pid == -1) {
			failed++;
			error = errno;
		} else if (waitpid(pid, NULL, 0) != pid) {
			perror("waitpid clone");
			return 1;
		}
		if (released && waitpid(released, NULL, 0) != released) {
			perror("waitpid released");
			return 1;
		}
	}
	if (failed) {
		printf("%d of %d clones failed: %s\n", failed, rounds, strerror(error));
		return 1;
	}
	puts("ok");
	return 0;
}
