#include "test.h"

#include <unistd.h>

enum { argument_count = 45000, too_many = 65536 };

static char *args[too_many + 1];

int main(int argc, char **argv)
{
	char *envp[] = { NULL };

	if (argc == argument_count) {
		for (int i = 0; i < argc; i++)
			if (strcmp(argv[i], "x") != 0)
				test_fail("argument changed across a page boundary");
		if (argv[argc])
			test_fail("missing argv terminator");
		test_pass();
	}

	/* An oversized pointer table must fail before replacing this image. */
	if (argc == too_many)
		test_fail("exec accepted an oversized argument vector");
	for (int i = 0; i < too_many; i++)
		args[i] = "x";
	execve(argv[0], args, envp);
	if (errno != E2BIG)
		test_perror("exec with oversized argument vector");

	/*
	 * The pointer table and strings together exceed the old 256 KiB
	 * argument blob. Strings now live on the Linux argument stack.
	 */
	args[argument_count] = NULL;
	execve(argv[0], args, envp);
	test_perror("exec with many short arguments");
}
