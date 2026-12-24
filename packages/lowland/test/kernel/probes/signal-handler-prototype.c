#include "test.h"

#include <signal.h>

/*
 * Older C programs leave the parameters out of a handler that doesn't need
 * them. That makes a WebAssembly function without any, which the kernel calls
 * with a signal number all the same.
 */
static volatile sig_atomic_t handled;

static void without_parameters()
{
	handled++;
}

static int with_result(int signo)
{
	handled += signo == SIGUSR2;
	return 7;
}

int main(void)
{
	struct sigaction action = { .sa_handler = (void (*)(int))with_result };

	if (signal(SIGUSR1, without_parameters) == SIG_ERR ||
	    sigaction(SIGUSR2, &action, 0) == -1)
		test_perror("install handlers");
	if (raise(SIGUSR1) != 0 || handled != 1)
		test_fail("the handler without parameters did not run");
	if (raise(SIGUSR2) != 0 || handled != 2)
		test_fail("the handler with a result did not run");
	test_pass();
}
