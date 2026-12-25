#include <limits.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

/*
 * A program's memory is a WebAssembly memory, which the kernel can't see: it
 * asks the host for the size. Prints what is wrong, or nothing.
 */

enum {
	wasm_page_kib = 64,
	small_kib = 8 << 10,
	large_kib = 32 << 10,
	huge_kib = 240 << 10,
};

extern char **environ;

static long memory_kib(void)
{
	return __builtin_wasm_memory_size(0) * wasm_page_kib;
}

static void grow(size_t kib)
{
	if (__builtin_wasm_memory_grow(0, kib / wasm_page_kib) == (size_t)-1) {
		puts("memory.grow failed");
		exit(1);
	}
}

static long peak_kib(int who)
{
	struct rusage usage;

	return getrusage(who, &usage) ? -1 : usage.ru_maxrss;
}

static long status_kib(pid_t pid, const char *name)
{
	char line[256];
	long value = -1;
	FILE *status;

	snprintf(line, sizeof(line), "/proc/%d/status", pid);
	status = fopen(line, "r");

	while (status && fgets(line, sizeof(line), status))
		if (!strncmp(line, name, strlen(name)))
			value = strtol(line + strlen(name), NULL, 10);
	if (status)
		fclose(status);
	return value;
}

static void check(const char *what, long actual, long least, long most)
{
	if (actual < least || actual > most) {
		printf("%s: %ld kB, not %ld to %ld\n", what, actual, least, most);
		exit(1);
	}
}

/*
 * getrusage() is exact at once. /proc has the size from the last tick or from
 * when the program last left its CPU, so sleep before reading it.
 *
 * ru_maxrss outlives exec, and a spawned program starts on its parent's memory,
 * so earlier_kib is what it may have from before.
 */
static void check_self(const char *when, long earlier_kib)
{
	long size = memory_kib();

	puts(when);
	check("ru_maxrss", peak_kib(RUSAGE_SELF), size,
	      size > earlier_kib ? size : earlier_kib);
	usleep(1000);
	check("VmRSS", status_kib(getpid(), "VmRSS:"), size, size);
	check("VmHWM", status_kib(getpid(), "VmHWM:"), size, size);
}

/*
 * Runs a child that grows by kib, then traps, exits or runs a small program, and
 * checks its peak. The figure is the most any child had, so each child must grow
 * more than the last.
 */
static void check_child(char *self, char *mode, long kib, int signal)
{
	char size[16];
	char *argv[] = { self, mode, size, NULL };
	int status;
	pid_t child;

	puts(mode);
	snprintf(size, sizeof(size), "%ld", kib);
	if (posix_spawn(&child, self, NULL, NULL, argv, environ) ||
	    waitpid(child, &status, 0) != child ||
	    (WIFSIGNALED(status) ? WTERMSIG(status) : status) != signal) {
		puts("the child ended in an unexpected way");
		exit(1);
	}
	check("the children's ru_maxrss", peak_kib(RUSAGE_CHILDREN), kib,
	      kib + large_kib - 1);
}

/*
 * A child that grows and goes to sleep at once takes no timer tick in between,
 * and must still show its size to others. It is given a while to get there.
 */
static void check_idle_child(char *self)
{
	char size[16];
	char *argv[] = { self, "sleep", size, NULL };
	long kib = 0;
	pid_t child;

	puts("sleep");
	snprintf(size, sizeof(size), "%d", large_kib);
	if (posix_spawn(&child, self, NULL, NULL, argv, environ)) {
		puts("posix_spawn failed");
		exit(1);
	}
	for (int tries = 0; tries < 50 && kib < large_kib; tries++) {
		usleep(100 * 1000);
		kib = status_kib(child, "VmRSS:");
	}
	kill(child, SIGKILL);
	waitpid(child, NULL, 0);
	check("the sleeping child's VmRSS", kib, large_kib, 2 * large_kib);
}

int main(int argc, char **argv)
{
	static char output[4096];

	/* what was checked is only worth printing with a failure */
	setvbuf(stdout, output, _IOFBF, sizeof(output));

	if (argc > 1) {
		grow(atol(argv[2]));
		if (!strcmp(argv[1], "trap"))
			__builtin_trap();
		if (!strcmp(argv[1], "sleep"))
			pause();
		if (!strcmp(argv[1], "exec")) {
			execl(argv[0], argv[0], "execed", "0", NULL);
			return 1;
		}
		if (!strcmp(argv[1], "execed")) {
			/* the size of the program before is gone, its peak not */
			check_self("after exec", huge_kib + large_kib);
			_Exit(0);
		}
		return 0;
	}

	check_self("at the start", LONG_MAX);
	grow(small_kib);
	check_self("after growing", 0);
	check("the children's ru_maxrss", peak_kib(RUSAGE_CHILDREN), 0, 0);
	check_child(argv[0], "trap", large_kib, SIGSEGV);
	check_child(argv[0], "exit", 2 * large_kib, 0);
	check_idle_child(argv[0]);
	check_child(argv[0], "exec", huge_kib, 0);
	check_self("after the children", 0);
	_Exit(0);
}
