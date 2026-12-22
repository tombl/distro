// Ends the way the test asks for in OUTCOME, to show the host tells the ways
// apart.
#include "test.h"

#include <fcntl.h>
#include <signal.h>
#include <sys/mount.h>
#include <sys/reboot.h>
#include <sys/utsname.h>

static void pass(void)
{
	struct utsname system;

	if (getppid() != 1)
		test_fail("the probe's parent is not PID 1");
	if (uname(&system) == -1)
		test_perror("uname");
	if (strcmp(system.sysname, "Linux") != 0)
		test_fail("uname did not report Linux");
	test_pass();
}

static void panic(void)
{
	if (mount("proc", "/proc", "proc", 0, NULL) == -1)
		test_perror("mount proc");
	write(open("/proc/sysrq-trigger", O_WRONLY), "c", 1);
}

static void input(void)
{
	char line[64];

	if (fgets(line, sizeof(line), stdin) == NULL)
		test_fail("the console has no input");
	printf("\nread: %s", line);
	test_pass();
}

int main(void)
{
	const char *outcome = getenv("OUTCOME");

	// The last line is unfinished, and init.c still has to start its own.
	printf("ready\nthe last words");
	fflush(stdout);
	if (strcmp(outcome, "pass") == 0)
		pass();
	if (strcmp(outcome, "input") == 0)
		input();
	if (strcmp(outcome, "status") == 0)
		_exit(3);
	if (strcmp(outcome, "signal") == 0)
		raise(SIGKILL);
	if (strcmp(outcome, "panic") == 0)
		panic();
	if (strcmp(outcome, "poweroff") == 0)
		reboot(RB_POWER_OFF);
	for (;;)
		pause();
}
