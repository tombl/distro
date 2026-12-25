#define _DEFAULT_SOURCE
#include "test.h"
#include <stdint.h>
#include <unistd.h>
int main(void)
{
	int down = 0;
	if (!malloc(100)) test_perror("malloc");
	for (int i = 0; i < 3; i++) {
		char *before = sbrk(0), *after;
		void *volatile big;
		printf("HUGE %d: break %p\n", i, (void *)before); fflush(stdout);
		errno = 0;
		big = malloc(SIZE_MAX / 2);
		int e = errno;
		after = sbrk(0);
		printf("HUGE %d: malloc %p errno %d break %p\n", i, big, e, (void *)after); fflush(stdout);
		down |= after < before;
	}
	if (down) test_fail("the break moved down");
	test_pass();
}
