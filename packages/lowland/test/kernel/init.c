// PID 1 of every probe's machine. It runs the probe at /test, reaps whatever
// is reparented to it, prints how the probe ended, and powers off.
//
// The host reads that line from the console, so a probe that fails, a kernel
// that panics and a machine that stops early are different results.
#include <errno.h>
#include <spawn.h>
#include <stdio.h>
#include <sys/reboot.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

extern char **environ;

int main(void)
{
	char *argv[] = { "/test", NULL };
	int status = 0;
	pid_t test;
	pid_t pid;
	int error = posix_spawn(&test, argv[0], NULL, NULL, argv, environ);

	if (error == 0) {
		do {
			pid = waitpid(-1, &status, 0);
			if (pid == -1 && errno != EINTR)
				error = errno;
		} while (pid != test && error == 0);
	}

	// The probe may have left its last line unfinished.
	if (error != 0)
		dprintf(STDOUT_FILENO, "\n::test error %d\n", error);
	else if (WIFSIGNALED(status))
		dprintf(STDOUT_FILENO, "\n::test signal %d\n", WTERMSIG(status));
	else
		dprintf(STDOUT_FILENO, "\n::test exit %d\n", WEXITSTATUS(status));
	tcdrain(STDOUT_FILENO);
	reboot(RB_POWER_OFF);

	// Exiting would panic the kernel and hide the failure to power off.
	perror("init: reboot");
	for (;;)
		pause();
}
