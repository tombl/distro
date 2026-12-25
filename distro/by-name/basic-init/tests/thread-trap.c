// A wasm trap in any thread, including the engine's stack overflow, must kill
// the whole process with SIGSEGV, as a fault does on any other architecture.
#include "test.h"

#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static volatile int depth;

// Keeps nothing on the stack in linear memory, so that the engine's own call
// stack is what runs out.
static __attribute__((noinline)) int recurse(int n)
{
	depth = n;
	if (n < 0)
		return 0;
	return recurse(n + 1) + depth;
}

static void overflow(void)
{
	depth = recurse(0);
}

static void unreachable(void)
{
	__builtin_trap();
}

static void out_of_bounds(void)
{
	*(volatile int *)(UINTPTR_MAX - 15) = 1;
}

static const struct {
	const char *name;
	void (*run)(void);
} traps[] = {
	{ "overflow", overflow },
	{ "unreachable", unreachable },
	{ "out-of-bounds", out_of_bounds },
};

static void *trap_thread(void *trap)
{
	traps[(intptr_t)trap].run();
	return NULL;
}

static void *blocked_thread(void *unused)
{
	(void)unused;
	for (;;)
		pause();
}

static void start(pthread_t *thread, void *(*fn)(void *), void *arg)
{
	if (pthread_create(thread, NULL, fn, arg) != 0)
		_exit(2);
}

// Who traps, and what the rest of the process is doing.
static void alone(intptr_t trap)
{
	traps[trap].run();
}

static void main_beside_blocked(intptr_t trap)
{
	pthread_t blocked;

	start(&blocked, blocked_thread, NULL);
	traps[trap].run();
}

static void thread_being_joined(intptr_t trap)
{
	pthread_t thread;

	start(&thread, trap_thread, (void *)trap);
	pthread_join(thread, NULL);
}

static void thread_beside_blocked(intptr_t trap)
{
	pthread_t blocked, thread;

	start(&blocked, blocked_thread, NULL);
	start(&thread, trap_thread, (void *)trap);
	pthread_join(blocked, NULL);
}

static void thread_after_main_exits(intptr_t trap)
{
	pthread_t thread;

	start(&thread, trap_thread, (void *)trap);
	pthread_exit(NULL);
}

static const struct {
	const char *name;
	void (*run)(intptr_t trap);
} scenarios[] = {
	{ "the only thread", alone },
	{ "main, beside a blocked thread", main_beside_blocked },
	{ "a thread main is joining", thread_being_joined },
	{ "a thread beside a blocked one", thread_beside_blocked },
	{ "a thread, after main exits", thread_after_main_exits },
};

#define COUNT(array) (sizeof(array) / sizeof((array)[0]))

static int check(char *self, size_t scenario, size_t trap)
{
	char scenario_arg[8], trap_arg[8];
	char *argv[] = { self, scenario_arg, trap_arg, NULL };
	siginfo_t info;
	int status, ret;
	pid_t pid;

	snprintf(scenario_arg, sizeof(scenario_arg), "%zu", scenario);
	snprintf(trap_arg, sizeof(trap_arg), "%zu", trap);
	ret = posix_spawn(&pid, self, NULL, NULL, argv, environ);
	if (ret) {
		errno = ret;
		test_perror("posix_spawn");
	}

	// SIGCHLD is blocked, so this waits for the child to die, but not for
	// ever: a child left hanging fails the test.
	sigset_t set;
	const struct timespec limit = { .tv_sec = 20 };
	sigemptyset(&set);
	sigaddset(&set, SIGCHLD);
	if (sigtimedwait(&set, &info, &limit) == -1) {
		printf("FAIL %s: %s: still running\n", scenarios[scenario].name,
		       traps[trap].name);
		kill(pid, SIGKILL);
		if (waitpid(pid, &status, 0) != pid)
			test_perror("waitpid");
		// The kill raised a SIGCHLD of its own.
		sigtimedwait(&set, &info, &(struct timespec){ 0 });
		return 1;
	}
	if (waitpid(pid, &status, 0) != pid)
		test_perror("waitpid");
	if (!WIFSIGNALED(status) || WTERMSIG(status) != SIGSEGV) {
		printf("FAIL %s: %s: status %#x, want SIGSEGV\n",
		       scenarios[scenario].name, traps[trap].name, status);
		return 1;
	}
	printf("ok %s: %s\n", scenarios[scenario].name, traps[trap].name);
	return 0;
}

int main(int argc, char *argv[])
{
	sigset_t set;
	int failures = 0;

	if (argc == 3) {
		scenarios[atoi(argv[1])].run(atoi(argv[2]));
		_exit(3);
	}

	sigemptyset(&set);
	sigaddset(&set, SIGCHLD);
	if (sigprocmask(SIG_BLOCK, &set, NULL) == -1)
		test_perror("sigprocmask");

	for (size_t scenario = 0; scenario < COUNT(scenarios); scenario++)
		for (size_t trap = 0; trap < COUNT(traps); trap++)
			failures += check("/init", scenario, trap);
	if (failures)
		test_fail("a trap did not kill its process with SIGSEGV");

	test_pass();
}
