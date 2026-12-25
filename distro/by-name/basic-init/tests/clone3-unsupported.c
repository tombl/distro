#include "test.h"

#include <asm/unistd.h>
#include <linux/sched.h>
#include <signal.h>

/*
 * clone3() can't say which function a child runs, so there is no way to start
 * one. Libraries fall back to clone() on ENOSYS.
 */
int main(void)
{
	struct clone_args args = { .flags = CLONE_FILES, .exit_signal = SIGCHLD };

	if (syscall(__NR_clone3, &args, sizeof(args)) != -1)
		test_fail("clone3() started a child without a function");
	if (errno != ENOSYS)
		test_perror("clone3");
	test_pass();
}
