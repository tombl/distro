#pragma once

#include <errno.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>

// init.c reports how the probe's own process ended, and that decides the test.
// A failure in a child the probe started must still fail it, so the child
// kills that process, whose wait status then reports the signal.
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

static _Noreturn void test_pass(void)
{
	fflush(NULL);
	_exit(0);
}
