#define _GNU_SOURCE
#include "test.h"

#include <signal.h>
#include <spawn.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

/*
 * Stops and continues a process group whose leader does nothing but start
 * programs, so most stop signals arrive while posix_spawn() is starting one.
 * If the new child could stop before it execs, its parent could never stop.
 */

extern char **environ;
static char *program;

static pid_t spawn_self(char *mode, const posix_spawnattr_t *attr)
{
	char *argv[] = { program, mode, NULL };
	pid_t pid;

	if (posix_spawn(&pid, program, NULL, attr, argv, environ))
		test_fail("posix_spawn");
	return pid;
}

static void timed_out(int signal)
{
	(void)signal;
	test_fail("the group did not stop");
}

int main(int argc, char **argv)
{
	posix_spawnattr_t attr;
	pid_t leader;
	int status;

	program = argv[0];
	if (argc > 1 && !strcmp(argv[1], "exit"))
		return 0;
	if (argc > 1)
		for (;;)
			waitpid(spawn_self("exit", NULL), NULL, 0);

	posix_spawnattr_init(&attr);
	posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETPGROUP);
	signal(SIGALRM, timed_out);
	leader = spawn_self("loop", &attr);
	for (int i = 0; i < 300; i++) {
		usleep(1000 + i * 7 % 2000);
		if (kill(-leader, SIGTSTP))
			test_perror("kill SIGTSTP");
		alarm(5);
		if (waitpid(leader, &status, WUNTRACED) != leader || !WIFSTOPPED(status) ||
		    WSTOPSIG(status) != SIGTSTP)
			test_fail("the leader did not stop");
		alarm(0);
		if (kill(-leader, SIGCONT))
			test_perror("kill SIGCONT");
	}
	kill(-leader, SIGKILL);
	waitpid(leader, &status, 0);
	return 0;
}
