#define _DEFAULT_SOURCE
#include "test.h"
#include <stdint.h>
#include <unistd.h>
/* libc.need_locks: makes LOCK take the lock in a program with one thread. */
extern struct { char a, b, c; volatile signed char need_locks; } __libc;
int main(void)
{
	void *volatile p;
	__libc.need_locks = 1;
	p = malloc(PTRDIFF_MAX);
	if (p || errno != ENOMEM) test_fail("nearly 2 GB");
	p = malloc(1);
	if (!p) test_perror("malloc after nearly 2 GB");
	p = malloc(1900u << 20);
	if (p || errno != ENOMEM) test_fail("sbrk did not fail");
	p = malloc(1);
	if (!p) test_perror("malloc after sbrk failed");
	if (__libc.need_locks != 1) test_fail("the lock was not in use");
	printf("LOCK released on both paths\n");
	test_pass();
}
