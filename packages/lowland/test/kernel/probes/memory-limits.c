#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <sched.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/sysinfo.h>
#include <sys/wait.h>
#include <unistd.h>

enum { mib = 1 << 20 };

extern char **environ;

static void put(const char *path, const char *text)
{
	int fd = open(path, O_WRONLY);

	if (fd == -1 || write(fd, text, strlen(text)) != (ssize_t)strlen(text))
		test_perror(path);
	close(fd);
}

static long number(const char *path, const char *name)
{
	char line[256];
	long value = -1;
	FILE *file = fopen(path, "r");

	if (!file)
		test_perror(path);
	while (fgets(line, sizeof(line), file))
		if (!strncmp(line, name, strlen(name)))
			value = strtol(line + strlen(name), NULL, 10);
	fclose(file);
	return value;
}

static long free_mib(void)
{
	struct sysinfo info;

	if (sysinfo(&info) == -1)
		test_perror("sysinfo");
	return info.freeram * info.mem_unit / mib;
}

/* The kernel's brk(), which a libc need not use. */
static uintptr_t kernel_brk(uintptr_t end)
{
	return syscall(214, end);
}

/* Takes memory until something stops it. */
static int take(int count)
{
	for (int taken = 0; taken < count; taken++) {
		char *bytes = malloc(mib);

		if (!bytes)
			return 1;
		memset(bytes, 1, mib);
		__asm__ volatile("" : : "r"(bytes) : "memory");
	}
	return 0;
}

/* The size changes behind the kernel's back, until the next system call. */
static int grow_raw(void)
{
	if (__builtin_wasm_memory_grow(0, 128 * 16) == (size_t)-1)
		return 1;
	pause();
	return 2;
}

static int child(void *unused)
{
	return 0;
}

/* The copy does not fit. Fork can say so, so nothing is killed. */
static int fork_large(void)
{
	static char stack[65536] __attribute__((aligned(16)));

	if (take(40))
		return 1;
	return clone(child, stack + sizeof(stack), SIGCHLD, NULL) != -1 ||
	       errno != ENOMEM;
}

static int run(char *mode)
{
	char *argv[] = { "/test", mode, NULL };
	pid_t child;
	int status;

	errno = posix_spawn(&child, "/test", NULL, NULL, argv, environ);
	if (errno)
		return -errno;
	if (waitpid(child, &status, 0) != child)
		test_perror("waitpid");
	return status;
}

static int killed(int status)
{
	return WIFSIGNALED(status) && WTERMSIG(status) == SIGKILL;
}

int main(int argc, char **argv)
{
	struct rlimit limit = { 32 * mib, RLIM_INFINITY };
	struct rlimit unlimited = { RLIM_INFINITY, RLIM_INFINITY };
	uintptr_t end;
	long before;

	if (argc > 1 && !strcmp(argv[1], "take"))
		return take(4096);
	if (argc > 1 && !strcmp(argv[1], "raw"))
		return grow_raw();
	if (argc > 1 && !strcmp(argv[1], "fork"))
		return fork_large();
	if (argc > 1)
		return 0;

	if (mkdir("/proc", 0755) == -1 && errno != EEXIST)
		test_perror("mkdir /proc");
	if (mount("proc", "/proc", "proc", 0, NULL) == -1)
		test_perror("mount /proc");
	if (mkdir("/cgroup", 0755) == -1)
		test_perror("mkdir /cgroup");
	if (mount("cgroup", "/cgroup", "cgroup2", 0, NULL) == -1)
		test_perror("mount cgroup2");

	/* A group's limit covers its programs, however they grow. */
	put("/cgroup/cgroup.subtree_control", "+memory");
	if (mkdir("/cgroup/box", 0755) == -1)
		test_perror("mkdir /cgroup/box");
	put("/cgroup/box/memory.max", "64M");
	put("/cgroup/box/cgroup.procs", "0");
	if (!killed(run("take")))
		test_fail("malloc went past memory.max");
	if (number("/cgroup/box/memory.events", "oom_kill ") != 1)
		test_fail("memory.events does not count the kill");
	if (!killed(run("raw")))
		test_fail("memory.grow went past memory.max");
	if (run("nothing"))
		test_fail("a killed program left its memory charged");
	if (run("fork"))
		test_fail("fork went past memory.max");
	if (number("/cgroup/box/memory.events", "oom_kill ") != 2)
		test_fail("a failed fork killed a program");
	put("/cgroup/cgroup.procs", "0");

	/* RLIMIT_DATA applies at once, to this running program. */
	if (setrlimit(RLIMIT_DATA, &limit) == -1)
		test_perror("setrlimit");
	before = free_mib();
	end = kernel_brk(0);
	if (kernel_brk(end + 33 * mib) != end)
		test_fail("brk went past RLIMIT_DATA");
	if (kernel_brk(end + 24 * mib) != end + 24 * mib)
		test_fail("brk stopped short of RLIMIT_DATA");
	if (before - free_mib() < 20)
		test_fail("sysinfo does not count the program's memory");
	if (setrlimit(RLIMIT_DATA, &unlimited) == -1)
		test_perror("setrlimit");

	/* Strict overcommit bounds what programs reserve, used or not. */
	put("/proc/sys/vm/overcommit_kbytes", "900000");
	put("/proc/sys/vm/overcommit_memory", "2");
	if (run("nothing"))
		test_fail("a program that fits the commit limit did not run");
	put("/proc/sys/vm/overcommit_kbytes", "700000");
	if (run("nothing") != -ENOMEM)
		test_fail("exec went past the commit limit");
	put("/proc/sys/vm/overcommit_memory", "0");
	if (run("nothing"))
		test_fail("exec failed without strict overcommit");
	test_pass();
}
