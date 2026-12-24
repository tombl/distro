// SIGKILL ends programs that run user code without ever entering the kernel.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define CHECK(condition)                                                      \
	do {                                                                  \
		if (!(condition)) {                                           \
			printf("%s:%d: %s (errno %d)\n", name, __LINE__,      \
			       #condition, errno);                            \
			exit(1);                                              \
		}                                                             \
	} while (0)

extern char **environ;
static const char *name = "setup";
static volatile unsigned long spins;

static void ready(void)
{
	write(3, "r", 1);
}

static void __attribute__((noreturn)) spin(void)
{
	for (;;)
		spins++;
}

static void *spin_thread(void *unused)
{
	(void)unused;
	ready();
	spin();
}

static void *pause_thread(void *unused)
{
	(void)unused;
	for (;;)
		pause();
}

static void spin_handler(int sig)
{
	(void)sig;
	ready();
	spin();
}

static void spin_siginfo(int sig, siginfo_t *info, void *context)
{
	(void)info;
	(void)context;
	spin_handler(sig);
}

static void start(void *(*fn)(void *))
{
	pthread_t thread;

	CHECK(pthread_create(&thread, NULL, fn, NULL) == 0);
}

// What the child does. It writes a byte to fd 3 once it is busy.
static int child(const char *mode)
{
	name = mode;
	if (!strcmp(mode, "loop")) {
		ready();
		spin();
	}
	if (!strcmp(mode, "thread")) {
		start(pause_thread);
		start(spin_thread);
		start(pause_thread);
		pause_thread(NULL);
	}
	if (!strcmp(mode, "threads")) {
		start(spin_thread);
		spin();
	}
	if (!strcmp(mode, "wait")) {
		static int word;

		ready();
		for (;;)
			__builtin_wasm_memory_atomic_wait32(&word, 0, -1);
	}
	if (!strcmp(mode, "handler") || !strcmp(mode, "siginfo")) {
		struct sigaction action = { .sa_handler = spin_handler };

		if (!strcmp(mode, "siginfo")) {
			action.sa_flags = SA_SIGINFO;
			action.sa_sigaction = spin_siginfo;
		}
		CHECK(sigaction(SIGUSR1, &action, NULL) == 0);
		raise(SIGUSR1);
	}
	if (!strcmp(mode, "exit")) {
		start(spin_thread);
		while (!spins)
			usleep(1000);
		exit(7);
	}
	// The thread may be anywhere between its start and its loop.
	if (!strcmp(mode, "exit-race")) {
		ready();
		start(spin_thread);
		for (unsigned i = getpid() * 2654435761u >> 18; i; i--)
			getppid();
		exit(7);
	}
	if (!strcmp(mode, "exec")) {
		start(spin_thread);
		while (!spins)
			usleep(1000);
		execl("/test", "/test", "exit-code", NULL);
	}
	if (!strcmp(mode, "exit-code"))
		return 7;
	if (!strcmp(mode, "cpu-limit") || !strcmp(mode, "hard cpu-limit")) {
		struct rlimit limit = { 1, 2 };

		if (mode[0] == 'h')
			signal(SIGXCPU, SIG_IGN);
		CHECK(setrlimit(RLIMIT_CPU, &limit) == 0);
		ready();
		spin();
	}
	// Enters the kernel at random times, to race with the kill.
	if (!strcmp(mode, "syscalls")) {
		ready();
		for (unsigned seed = getpid();; seed = seed * 1103515245 + 12345) {
			for (unsigned i = seed >> 20; i; i--)
				spins++;
			getppid();
		}
	}
	if (!strcmp(mode, "threads-race")) {
		ready();
		for (;;) {
			start(pause_thread);
			for (unsigned i = 0; i < 10000; i++)
				spins++;
		}
	}
	return 99;
}

static pid_t run(const char *mode, int *pipe_out)
{
	posix_spawn_file_actions_t actions;
	char *argv[] = { "/test", (char *)mode, NULL };
	int fds[2];
	char byte;
	pid_t pid;

	CHECK(pipe2(fds, O_CLOEXEC) == 0);
	CHECK(posix_spawn_file_actions_init(&actions) == 0);
	CHECK(posix_spawn_file_actions_adddup2(&actions, fds[1], 3) == 0);
	CHECK(posix_spawn(&pid, "/test", &actions, NULL, argv, environ) == 0);
	posix_spawn_file_actions_destroy(&actions);
	close(fds[1]);
	CHECK(read(fds[0], &byte, 1) == 1);
	*pipe_out = fds[0];
	return pid;
}

static double now(void)
{
	struct timespec time;

	clock_gettime(CLOCK_MONOTONIC, &time);
	return time.tv_sec * 1e3 + time.tv_nsec / 1e6;
}

// Waits for the child, which holds the pipe until all of it is gone.
static int reap(pid_t pid, int pipe, int timeout)
{
	struct pollfd hangup = { .fd = pipe };
	double start = now();
	int status;

	CHECK(poll(&hangup, 1, timeout) == 1);
	CHECK(waitpid(pid, &status, 0) == pid);
	close(pipe);
	printf("%s: %.1f ms\n", name, now() - start);
	return status;
}

static void check_kill(const char *mode, int sig)
{
	int pipe, status;
	pid_t pid;

	name = mode;
	pid = run(mode, &pipe);
	usleep(20000);
	CHECK(kill(pid, sig) == 0);
	status = reap(pid, pipe, 20000);
	CHECK(WIFSIGNALED(status) && WTERMSIG(status) == sig);
}

static void check_cpu_limit(const char *mode, int sig)
{
	int pipe, status;
	pid_t pid;

	name = mode;
	pid = run(name, &pipe);
	status = reap(pid, pipe, 20000);
	CHECK(WIFSIGNALED(status) && WTERMSIG(status) == sig);
}

static void check_exit(const char *mode)
{
	int pipe, status;
	pid_t pid;

	name = mode;
	pid = run(mode, &pipe);
	status = reap(pid, pipe, 20000);
	CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 7);
}

static void check_race(const char *mode, int sig, int rounds)
{
	unsigned seed = 1;

	name = mode;
	for (int i = 0; i < rounds; i++) {
		int pipe, status;
		pid_t pid = run(mode, &pipe);
		struct pollfd hangup = { .fd = pipe };

		seed = seed * 1103515245 + 12345;
		for (unsigned spin = seed >> 16; spin; spin--)
			spins++;
		kill(pid, sig);
		CHECK(poll(&hangup, 1, 20000) == 1);
		CHECK(waitpid(pid, &status, 0) == pid);
		CHECK(sig ? WIFSIGNALED(status) && WTERMSIG(status) == sig :
			    WIFEXITED(status) && WEXITSTATUS(status) == 7);
		close(pipe);
	}
	printf("%s: %d rounds\n", name, rounds);
}

static char stack[65536] __attribute__((aligned(16)));
static volatile unsigned long shared;

static int spin_shared(void *unused)
{
	(void)unused;
	for (;;)
		shared++;
}

// The memory outlives the child, so its loop must have ended with it.
static void check_shared_memory(void)
{
	unsigned long before;
	int status;
	pid_t pid;

	name = "shared memory";
	pid = clone(spin_shared, stack + sizeof(stack), CLONE_VM | SIGCHLD, NULL);
	CHECK(pid > 0);
	while (!shared)
		usleep(1000);
	CHECK(kill(pid, SIGKILL) == 0);
	CHECK(waitpid(pid, &status, 0) == pid);
	CHECK(WIFSIGNALED(status) && WTERMSIG(status) == SIGKILL);
	before = shared;
	usleep(50000);
	CHECK(shared == before);
	printf("%s: ok\n", name);
}

static void check_cpu_time(void)
{
	struct rusage usage;

	name = "cpu time";
	CHECK(getrusage(RUSAGE_CHILDREN, &usage) == 0);
	printf("%s: %ld.%06ld s\n", name, (long)usage.ru_utime.tv_sec,
	       (long)usage.ru_utime.tv_usec);
	CHECK(usage.ru_utime.tv_sec > 0 || usage.ru_utime.tv_usec > 100000);
}

int main(int argc, char **argv)
{
	setvbuf(stdout, NULL, _IOLBF, 0);
	if (argc > 1)
		return child(argv[1]);

	check_kill("loop", SIGKILL);
	check_kill("loop", SIGTERM);
	check_kill("thread", SIGKILL);
	check_kill("threads", SIGKILL);
	check_kill("wait", SIGKILL);
	check_kill("handler", SIGKILL);
	check_kill("siginfo", SIGKILL);
	check_exit("exit");
	check_exit("exec");
	check_cpu_limit("cpu-limit", SIGXCPU);
	check_cpu_limit("hard cpu-limit", SIGKILL);
	check_cpu_time();
	check_race("syscalls", SIGKILL, 100);
	check_race("threads-race", SIGKILL, 30);
	// WebKit never ends a loop, so each of these rounds costs it a core, and
	// it would wait for ever for the memory that the last loop writes to.
	check_race("exit-race", 0, getenv("ENDLESS") ? 5 : 100);
	if (!getenv("ENDLESS"))
		check_shared_memory();
	return 0;
}
