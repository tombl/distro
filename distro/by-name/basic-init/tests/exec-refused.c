#include "test.h"

#include <unistd.h>

int main(void)
{
	static char *const programs[] = {
		"/bin/module-defined-memory",
		"/bin/exported-start",
		"/bin/active-data",
		"/bin/start-function",
		"/bin/invalid-code",
	};

	for (size_t i = 0; i < sizeof(programs) / sizeof(*programs); i++) {
		char *const argv[] = { programs[i], NULL };

		execv(argv[0], argv);
		if (errno != ENOEXEC)
			test_perror(programs[i]);
	}
	test_pass();
}
