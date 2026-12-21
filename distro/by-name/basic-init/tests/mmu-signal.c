#define _GNU_SOURCE
#include "test.h"

#include <signal.h>
#include <stdint.h>
#include <sys/mman.h>
#include <sys/time.h>

static volatile sig_atomic_t alarms, repairs;
static volatile uint32_t *guard;
static volatile uint32_t work;
static size_t page;

static void handle_alarm(int sig)
{
	alarms++;
}

static void repair(int sig, siginfo_t *info, void *ctx)
{
	if (info->si_addr != (void *)guard || info->si_code != SEGV_ACCERR ||
	    ++repairs != 1 || mprotect((void *)guard, page, PROT_READ | PROT_WRITE))
		_exit(2);
}

int main(void)
{
	struct sigaction alrm = { .sa_handler = handle_alarm };
	struct sigaction segv = { .sa_sigaction = repair, .sa_flags = SA_SIGINFO };
	struct itimerval timer = { .it_value.tv_usec = 25000 };

	if (sigaction(SIGALRM, &alrm, NULL) || sigaction(SIGSEGV, &segv, NULL))
		test_perror("sigaction");
	page = sysconf(_SC_PAGESIZE);
	guard = mmap(NULL, page, PROT_READ, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	if (guard == MAP_FAILED) test_perror("mmap");
	if (*guard) test_fail("new mapping is not zero");
	*guard = 37;
	if (*guard != 37 || repairs != 1) test_fail("store was not retried");

	if (setitimer(ITIMER_REAL, &timer, NULL)) test_perror("setitimer");
	/* No kernel calls or new addresses until the signal arrives. */
	while (!alarms) work++;
	if (!work || alarms != 1) test_fail("missed SIGALRM in a tight loop");
	test_pass();
}
