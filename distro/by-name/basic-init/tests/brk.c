#define _DEFAULT_SOURCE
#include "test.h"

#include <stdint.h>
#include <unistd.h>

int main(void)
{
	char *start = sbrk(0);

	if (start == (void *)-1)
		test_perror("sbrk");
	/* musl reserves changes to the break for its own allocator. */
	errno = 0;
	if (sbrk(1) != (void *)-1 || errno != ENOMEM || sbrk(0) != start)
		test_fail("sbrk changed musl's program break");

	/* The Linux syscall still accepts an exact byte address. */
	if ((char *)syscall(SYS_brk, start + 1) != start + 1 ||
	    sbrk(0) != start + 1)
		test_fail("kernel rounded the program break");
	*(volatile char *)start = 42;
	if ((char *)syscall(SYS_brk, start) != start || sbrk(0) != start)
		test_fail("kernel did not shrink the program break");
	test_pass();
}
