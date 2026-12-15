// The earliest userspace oracle: PID 1 reports what it observes on the
// console, and the host test (boot.test.ts) decides whether it is right.
#include <sched.h>
#include <stdio.h>
#include <sys/utsname.h>
#include <unistd.h>

int main(void)
{
	struct utsname system;

	printf("::boot::pid %d\n", getpid());
	if (uname(&system) == 0)
		printf("::boot::uname %s %s\n", system.sysname, system.machine);
	else
		perror("::boot::uname failed");
	puts("::boot::done");
	fflush(stdout);
	for (;;)
		sched_yield();
}
