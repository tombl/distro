#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <spawn.h>
#include <sys/mount.h>
#include <sys/wait.h>
#include <time.h>

/*
 * Only a program's own worker can read its memory, and it can't be interrupted
 * between system calls. So other processes read the arguments and environment
 * it was started with, and don't wait for it.
 */
#define BUSY_SECONDS 3

static const char args_at_exec[] = "/init\0busy\0first";
static const char env_at_exec[] = "PROBE=first";

static void pin(int cpu)
{
	cpu_set_t set;

	CPU_ZERO(&set);
	CPU_SET(cpu, &set);
	if (sched_setaffinity(0, sizeof(set), &set) == -1)
		test_perror("sched_setaffinity");
}

static double now(void)
{
	struct timespec ts;

	if (clock_gettime(CLOCK_MONOTONIC, &ts) == -1)
		test_perror("clock_gettime");
	return ts.tv_sec + ts.tv_nsec / 1e9;
}

static _Noreturn void busy(char **argv)
{
	char *probe = getenv("PROBE");
	int word = 0;

	if (!probe)
		test_fail("PROBE is not set");
	pin(1);
	memcpy(argv[2], "other", 5);
	memcpy(probe, "other", 5);
	if (write(STDOUT_FILENO, "r", 1) != 1)
		_exit(1);
	/* Holds the CPU in user mode for a known time, on any machine. */
	__builtin_wasm_memory_atomic_wait32(&word, 0, BUSY_SECONDS * 1000000000LL);
	_exit(0);
}

static void expect_file(pid_t pid, const char *name, const char *want, size_t size)
{
	char path[64], got[256], message[128];
	double start = now(), seconds;
	ssize_t length;
	int fd;

	snprintf(path, sizeof(path), "/proc/%d/%s", pid, name);
	fd = open(path, O_RDONLY);
	if (fd == -1)
		test_perror(path);
	length = read(fd, got, sizeof(got));
	if (length == -1)
		test_perror(path);
	close(fd);
	seconds = now() - start;

	if ((size_t)length != size || memcmp(got, want, size) != 0) {
		snprintf(message, sizeof(message),
			 "%s of a busy program has %zd bytes, not the %zu it started with",
			 name, length, size);
		test_fail(message);
	}
	if (seconds > 1) {
		snprintf(message, sizeof(message),
			 "reading %s of a busy program took %.1f s", name, seconds);
		test_fail(message);
	}
}

int main(int argc, char **argv)
{
	char *child_argv[] = { "/init", "busy", "first", NULL };
	char *child_envp[] = { "PROBE=first", NULL };
	posix_spawn_file_actions_t actions;
	int ready[2], status, err;
	pid_t pid;
	char byte;

	if (argc == 3 && strcmp(argv[1], "busy") == 0)
		busy(argv);

	if (mount("proc", "/proc", "proc", 0, NULL) == -1 && errno != EBUSY)
		test_perror("mount /proc");
	pin(0);
	if (pipe2(ready, O_CLOEXEC) == -1)
		test_perror("pipe2");
	posix_spawn_file_actions_init(&actions);
	posix_spawn_file_actions_adddup2(&actions, ready[1], STDOUT_FILENO);
	err = posix_spawn(&pid, "/init", &actions, NULL, child_argv, child_envp);
	if (err) {
		errno = err;
		test_perror("posix_spawn");
	}
	close(ready[1]);
	if (read(ready[0], &byte, 1) != 1)
		test_fail("the busy program never started");

	expect_file(pid, "cmdline", args_at_exec, sizeof(args_at_exec));
	expect_file(pid, "environ", env_at_exec, sizeof(env_at_exec));
	/* Otherwise the reads above didn't race with a busy program at all. */
	if (waitpid(pid, &status, WNOHANG) != 0)
		test_fail("the busy program ended before its files were read");

	if (waitpid(pid, &status, 0) != pid)
		test_perror("waitpid");
	if (!WIFEXITED(status) || WEXITSTATUS(status) != 0)
		test_fail("the busy program failed");
	test_pass();
}
