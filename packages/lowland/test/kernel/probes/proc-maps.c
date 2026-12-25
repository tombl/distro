#include "test.h"

#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <sys/mount.h>
#include <sys/wait.h>

extern char **environ;

/* Reads the one range in a maps file, and returns its end. */
static uint64_t range(const char *path)
{
	unsigned long long start, end = 0;
	char line[256], mode[5];
	FILE *maps = fopen(path, "re");

	if (!maps)
		test_perror(path);
	if (!fgets(line, sizeof(line), maps))
		test_fail("maps is empty");
	if (sscanf(line, "%llx-%llx %4s", &start, &end, mode) != 3)
		test_fail("maps has a line of another form");
	if (start != 0 || strcmp(mode, "rw-p") != 0)
		test_fail("the range isn't the program's memory");
	if (fgets(line, sizeof(line), maps))
		test_fail("maps has a second range");
	fclose(maps);
	return end;
}

int main(int argc, char **argv)
{
	char path[64], *arguments[] = { argv[0], "wait", NULL };
	uint64_t before, after;
	char *block;
	pid_t pid;

	if (argc > 1)
		for (;;)
			pause();

	if (mount("proc", "/proc", "proc", 0, NULL) == -1)
		test_perror("mount /proc");
	before = range("/proc/self/maps");
	if (before != (uint64_t)__builtin_wasm_memory_size(0) << 16)
		test_fail("the range doesn't end where the memory does");

	/* A program looks for the address of something it has just allocated. */
	block = malloc(32 << 20);
	if (!block)
		test_perror("malloc");
	after = range("/proc/self/maps");
	if (after <= before || (uintptr_t)block + (32 << 20) > after)
		test_fail("the range doesn't include a new allocation");

	errno = posix_spawn(&pid, "/test", NULL, NULL, arguments, environ);
	if (errno != 0)
		test_perror("posix_spawn");
	snprintf(path, sizeof(path), "/proc/%d/maps", pid);
	if (range(path) == 0)
		test_fail("another process has no memory");
	kill(pid, SIGKILL);
	waitpid(pid, NULL, 0);
	test_pass();
}
