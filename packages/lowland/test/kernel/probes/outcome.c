// Ends the way the test asks for, to show the host tells the ways apart.
#include "test.h"

#include <fcntl.h>
#include <signal.h>
#include <sys/mount.h>
#include <sys/reboot.h>
#include <sys/utsname.h>

static void panic(void)
{
	if (mount("proc", "/proc", "proc", 0, NULL) == -1)
		test_perror("mount proc");
	write(open("/proc/sysrq-trigger", O_WRONLY), "c", 1);
}

static void run_by_init(void)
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

int main(void)
{
	(void)panic;
	(void)run_by_init;
	printf("the last words");
	fflush(stdout);
	OUTCOME;
}
