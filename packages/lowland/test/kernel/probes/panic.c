// PID 1 of a machine that panics the way PANIC on the kernel command line asks.
#include "test.h"

#include <fcntl.h>
#include <spawn.h>
#include <sys/mount.h>
#include <termios.h>

extern char **environ;

int main(int argc, char **argv)
{
	const char *panic = getenv("PANIC");
	int trigger;

	// Enter the kernel on every turn: it cannot preempt a loop that never does,
	// and PID 1 needs a CPU to panic from.
	if (argc > 1)
		for (;;)
			getppid();

	if (mount("proc", "/proc", "proc", 0, NULL) == -1)
		test_perror("mount proc");
	trigger = open("/proc/sysrq-trigger", O_WRONLY);
	if (trigger == -1)
		test_perror("open sysrq-trigger");

	if (strcmp(panic, "busy") == 0) {
		char *busy[] = { argv[0], "busy", NULL };
		long cpus = sysconf(_SC_NPROCESSORS_ONLN);
		pid_t pid;

		if (cpus != 4)
			test_fail("the machine does not have 4 CPUs");
		for (long i = 0; i < cpus; i++)
			if (posix_spawn(&pid, "/init", NULL, NULL, busy, environ) != 0)
				test_fail("posix_spawn");
		// Let them spread over the CPUs.
		sleep(1);
	}

	printf("panicking\n");
	fflush(stdout);
	tcdrain(STDOUT_FILENO);
	if (strcmp(panic, "exit") == 0)
		return 0;
	write(trigger, "c", 1);
	test_fail("the kernel did not panic");
}
