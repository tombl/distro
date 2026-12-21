#include "test.h"

#include <unistd.h>

static void expect_rejected(char *path)
{
	char *const argv[] = { path, NULL };

	execv(path, argv);
	if (errno != ENOEXEC)
		test_perror(path);
}

int main(void)
{
	/* Neither executable may create a second memory or grow machine RAM. */
	expect_rejected("/bin/module-defined-memory");
	expect_rejected("/bin/memory-grow");
	test_pass();
}
