#define _GNU_SOURCE
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

/*
 * A task's CPU time is charged to user mode while its own code runs, and to
 * the kernel while its system calls do, in getrusage(), /proc/stat and
 * ITIMER_VIRTUAL. The kernel cannot interrupt a program that makes no system
 * calls, so readers must also see time the next tick has yet to charge.
 */

/* Ticks sample CPU time, 100 a second, so allow for a share of them. */
#define SHARE 0.8

static volatile uint32_t sink;
static volatile sig_atomic_t fired;

static _Noreturn void fail(const char *what)
{
	perror(what);
	exit(1);
}

static void on_virtual_alarm(int sig)
{
	(void)sig;
	fired = 1;
}

static double monotonic(void)
{
	struct timespec now;

	clock_gettime(CLOCK_MONOTONIC, &now);
	return now.tv_sec + now.tv_nsec / 1e9;
}

static void usage(double *user, double *system)
{
	struct rusage usage;

	if (getrusage(RUSAGE_SELF, &usage) == -1)
		fail("getrusage");
	*user = usage.ru_utime.tv_sec + usage.ru_utime.tv_usec / 1e6;
	*system = usage.ru_stime.tv_sec + usage.ru_stime.tv_usec / 1e6;
}

/* The machine's user and system time in seconds, from /proc/stat. */
static void machine_usage(double *user, double *system)
{
	unsigned long long u, n, s;
	FILE *stat = fopen("/proc/stat", "r");

	if (stat == NULL || fscanf(stat, "cpu %llu %llu %llu", &u, &n, &s) != 3)
		fail("/proc/stat");
	fclose(stat);
	*user = (double)(u + n) / sysconf(_SC_CLK_TCK);
	*system = (double)s / sysconf(_SC_CLK_TCK);
}

static void compute(uint64_t rounds)
{
	uint32_t x = sink | 1;

	for (uint64_t i = 0; i < rounds; i++) {
		x ^= x << 13;
		x ^= x >> 17;
		x ^= x << 5;
	}
	sink = x;
}

static void expect(const char *what, double got, double spent)
{
	printf("%s: %.2f s of %.2f s\n", what, got, spent);
	if (got < spent * SHARE)
		exit(1);
}

int main(int argc, char **argv)
{
	double u0, s0, u1, s1, mu0, ms0, mu1, ms1, start, spent;
	struct itimerval timer = { .it_value.tv_usec = 100000 };
	static char zeros[1 << 20];
	uint64_t rounds = 1 << 20;
	int fd;

	/*
	 * Hold a guest CPU in user mode for a known interval without a
	 * syscall, independent of host speed. Stay alive for one more
	 * sample after the kernel has accounted for the missed ticks.
	 */
	if (argc == 2 && !strcmp(argv[1], "busy")) {
		int word = 0;

		/* Foreign readers see the exec strings even after an in-place rewrite. */
		argv[1][0] = 'X';
		char *probe = getenv("PROBE");
		if (probe)
			probe[0] = 'X';
		if (close(creat("/tmp/ready", 0600)))
			fail("ready");
		__builtin_wasm_memory_atomic_wait32(&word, 0, 3000000000LL);
		if (close(creat("/tmp/done", 0600)))
			fail("done");
		sleep(1);
		return 0;
	}

	/* The rounds that take over a second, with no system call during them. */
	for (;;) {
		usage(&u0, &s0);
		machine_usage(&mu0, &ms0);
		start = monotonic();
		compute(rounds);
		spent = monotonic() - start;
		usage(&u1, &s1);
		machine_usage(&mu1, &ms1);
		if (spent > 1)
			break;
		rounds *= 2;
	}
	expect("user time of a computation", u1 - u0, spent);
	expect("user time in /proc/stat", mu1 - mu0, spent);

	fd = open("/dev/zero", O_RDONLY | O_CLOEXEC);
	if (fd == -1)
		fail("/dev/zero");
	usage(&u0, &s0);
	machine_usage(&mu0, &ms0);
	start = monotonic();
	while (monotonic() - start < 1)
		for (int i = 0; i < 100; i++)
			if (read(fd, zeros, sizeof(zeros)) != sizeof(zeros))
				fail("read");
	spent = monotonic() - start;
	usage(&u1, &s1);
	machine_usage(&mu1, &ms1);
	expect("system time of reads", s1 - s0, spent);
	expect("system time in /proc/stat", ms1 - ms0, spent);

	if (signal(SIGVTALRM, on_virtual_alarm) == SIG_ERR ||
	    setitimer(ITIMER_VIRTUAL, &timer, NULL) == -1)
		fail("ITIMER_VIRTUAL");
	for (start = monotonic(); !fired;) {
		compute(1 << 20);
		if (monotonic() - start > 5) {
			puts("ITIMER_VIRTUAL did not expire in 5 s of computing");
			return 1;
		}
	}
	return 0;
}
