#pragma once

#include <errno.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>

// The harness decides a test by its exit status. A failure in a child the
// test started must still fail the test, so it kills the test's own process,
// whose wait status then reports the signal.
static pid_t test_main_pid;

__attribute__((constructor)) static void test_record_main_pid(void)
{
	test_main_pid = getpid();
}

static _Noreturn void test_fail(const char *message)
{
	printf("test failed: %s\n", message);
	fflush(stdout);
	if (test_main_pid != 0 && getpid() != test_main_pid)
		// SIGKILL, without <signal.h>: tests that include the uapi
		// signal headers cannot also include libc's.
		syscall(SYS_kill, test_main_pid, 9);
	_exit(1);
}

static _Noreturn void test_perror(const char *operation)
{
	char message[256];

	snprintf(message, sizeof(message), "%s: %s", operation, strerror(errno));
	test_fail(message);
}

/* Fails with the condition, where it is, and errno unless it holds. */
#define CHECK(condition)                                                \
	do {                                                            \
		if (!(condition)) {                                     \
			printf("line %d, errno %d\n", __LINE__, errno); \
			test_fail(#condition);                          \
		}                                                       \
	} while (0)

static _Noreturn void test_pass(void)
{
	fflush(NULL);
	_exit(0);
}
