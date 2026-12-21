#pragma once

#include <errno.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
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

static _Noreturn void test_pass(void)
{
	fflush(NULL);
	_exit(0);
}

// Leave exactly headroom bytes of RLIMIT_AS available without assuming an
// executable size, stack VMA size or allocator layout. PROT_NONE counts
// against the limit without populating any data pages.
static inline void test_limit_address_space(size_t headroom)
{
	const size_t limit = 32 * 1024 * 1024;
	const size_t page = sysconf(_SC_PAGESIZE);
	struct rlimit r;
	void *reserve;

	if (getrlimit(RLIMIT_AS, &r))
		test_perror("getrlimit");
	r.rlim_cur = limit;
	if (setrlimit(RLIMIT_AS, &r))
		test_perror("setrlimit");
	reserve = mmap(NULL, headroom, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	if (reserve == MAP_FAILED)
		test_perror("reserve address space");
	for (size_t used = 0; ; used += page) {
		if (used >= limit)
			test_fail("mmap exceeded RLIMIT_AS");
		if (mmap(NULL, page, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0) == MAP_FAILED)
			break;
	}
	if (errno != ENOMEM)
		test_perror("exhaust address space");
	if (munmap(reserve, headroom))
		test_perror("release address space");
}
