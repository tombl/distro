#define _GNU_SOURCE
#include "test.h"

#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

/*
 * A fork-like clone (no CLONE_VM) is a COPY clone: its worker copies the
 * parent's memory. Its first exec runs in place, in that memory, which the
 * host zeroes for the new image past the point of no return. Each case here
 * execs from such a child: the new image must find its memory as a fresh
 * one would be, an image that cannot use the memory must still run (in a
 * successor), a failed exec must leave the child running, and a start
 * function that traps past the point of no return must kill the child.
 */
enum { loop_rounds = 50, dirty_bytes = 4 << 20 };

static const size_t stack_size = 64 * 1024;
static char *stack;

/* Zero in a fresh image: the parent writes it before forking. */
static char bss[1 << 20];

static void exec_self(const char *mode)
{
	char *argv[] = { "/tmp/p", (char *)mode, "-", NULL };
	char *envp[] = { NULL };

	execve("/tmp/p", argv, envp);
}

static pid_t clone_child(int (*fn)(void *), void *arg)
{
	pid_t pid = clone(fn, stack + stack_size, SIGCHLD, arg);

	if (pid == -1)
		test_perror("clone");
	return pid;
}

static void expect_exit(pid_t pid, int code, const char *what)
{
	char message[128];
	int status;

	if (waitpid(pid, &status, 0) != pid)
		test_perror("waitpid");
	if (!WIFEXITED(status) || WEXITSTATUS(status) != code) {
		snprintf(message, sizeof(message), "%s: status %#x, want exit %d",
			 what, status, code);
		test_fail(message);
	}
}

static int exec_child(void *mode)
{
	exec_self(mode);
	_exit(127);
}

/* The new image's static and heap memory read as zero. */
static void fresh_memory(void)
{
	char *dirty = malloc(dirty_bytes);

	if (!dirty)
		test_perror("malloc");
	memset(dirty, 0xa5, dirty_bytes);
	memset(bss, 0x5a, sizeof(bss));
	expect_exit(clone_child(exec_child, "check-zero"), 0, "fresh memory");
	free(dirty);
	memset(bss, 0, sizeof(bss));
}

/*
 * data-past-memory's maximum is two pages, below this memory's, so it gets
 * a successor, where it fails to instantiate: the exec fails, and the child
 * runs on to exec again, in place.
 */
static int lower_maximum_child(void *unused)
{
	char *argv[] = { "/tmp/data-past-memory", NULL };
	char *envp[] = { NULL };

	(void)unused;
	execve(argv[0], argv, envp);
	if (errno != ENOEXEC && errno != ENOMEM)
		_exit(103);
	exec_self("exit-0");
	_exit(102);
}

static void lower_maximum(void)
{
	expect_exit(clone_child(lower_maximum_child, NULL), 0,
		    "a lower maximum, then an exec in place");
}

/* start-trap-large traps in its start function, which runs past the commit. */
static int start_trap_child(void *unused)
{
	char *argv[] = { "/tmp/start-trap-large", NULL };
	char *envp[] = { NULL };

	(void)unused;
	execve(argv[0], argv, envp);
	_exit(errno == ENOEXEC ? 104 : 105);
}

static void start_trap(void)
{
	char message[128];
	int status;
	pid_t pid = clone_child(start_trap_child, NULL);

	if (waitpid(pid, &status, 0) != pid)
		test_perror("waitpid");
	if (!WIFSIGNALED(status) || WTERMSIG(status) != SIGSEGV) {
		snprintf(message, sizeof(message),
			 "start function trap: status %#x, want SIGSEGV", status);
		test_fail(message);
	}
}

/* The exec'd image owns its memory: its own exec gets a successor. */
static void exec_chain(void)
{
	expect_exit(clone_child(exec_child, "chain"), 0, "exec chain");
}

static void exec_loop(void)
{
	int i;

	for (i = 0; i < loop_rounds; i++)
		expect_exit(clone_child(exec_child, "exit-0"), 0, "exec loop");
}

static void run(const char *name, void (*test)(void))
{
	test();
	printf("copy-exec: %s: ok\n", name);
	fflush(stdout);
}

static int leaf(const char *mode)
{
	char *heap;
	size_t i;

	if (!strcmp(mode, "exit-0"))
		_exit(0);
	if (!strcmp(mode, "chain"))
		exec_self("exit-0");
	if (strcmp(mode, "check-zero"))
		_exit(115);
	for (i = 0; i < sizeof(bss); i++)
		if (((volatile char *)bss)[i])
			_exit(110);
	heap = malloc(dirty_bytes);
	if (!heap)
		_exit(111);
	for (i = 0; i < dirty_bytes; i++)
		if (((volatile char *)heap)[i])
			_exit(112);
	_exit(0);
}

int main(int argc, char **argv)
{
	if (argc > 2)
		return leaf(argv[1]);

	stack = malloc(stack_size);
	if (!stack)
		test_perror("malloc");

	run("the new image's memory reads as zero", fresh_memory);
	run("an image with a lower maximum", lower_maximum);
	run("a start function that traps", start_trap);
	run("exec from the exec'd image", exec_chain);
	run("fork and exec in a loop", exec_loop);
	test_pass();
}
