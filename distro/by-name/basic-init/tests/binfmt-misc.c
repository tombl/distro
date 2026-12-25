// Registers this test as the interpreter of a made-up kind of program, then
// starts one by its name.
#include "test.h"

#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#define PROGRAM "/tmp/program"

static void write_file(const char *path, const char *text)
{
	int fd = open(path, O_WRONLY | O_CREAT, 0755);

	if (fd == -1)
		test_perror(path);
	if (write(fd, text, strlen(text)) != (ssize_t)strlen(text))
		test_perror(path);
	if (close(fd) == -1)
		test_perror(path);
}

int main(int argc, char **argv)
{
	char *program_argv[] = { "replaced", "one", "two words", NULL };
	char *envp[] = { NULL };
	pid_t child;
	int status;

	// As the interpreter: the program's path takes the place of its argv[0].
	if (argc > 1) {
		if (argc != 4 || strcmp(argv[1], PROGRAM) != 0 ||
		    strcmp(argv[2], "one") != 0 ||
		    strcmp(argv[3], "two words") != 0)
			test_fail("the interpreter got other arguments");
		_exit(42);
	}

	write_file(PROGRAM, "\x7fOTHER and the rest");
	if (posix_spawn(&child, PROGRAM, NULL, NULL, program_argv, envp) != ENOEXEC)
		test_fail("an unknown program did not fail with ENOEXEC");

	if (mkdir("/tmp/binfmt", 0755) == -1)
		test_perror("mkdir");
	if (mount("binfmt_misc", "/tmp/binfmt", "binfmt_misc", 0, NULL) == -1)
		test_perror("mount binfmt_misc");
	write_file("/tmp/binfmt/register", ":other:M::\x7fOTHER::/init:");

	if ((errno = posix_spawn(&child, PROGRAM, NULL, NULL, program_argv, envp)) != 0)
		test_perror("start a registered program");
	if (waitpid(child, &status, 0) != child)
		test_perror("waitpid");
	if (!WIFEXITED(status) || WEXITSTATUS(status) != 42)
		test_fail("the interpreter did not run");

	write_file("/tmp/binfmt/other", "-1");
	if (posix_spawn(&child, PROGRAM, NULL, NULL, program_argv, envp) != ENOEXEC)
		test_fail("the program still starts after its interpreter was removed");

	test_pass();
}
