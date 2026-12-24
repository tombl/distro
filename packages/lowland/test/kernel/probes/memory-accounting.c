#include "test.h"

#include <spawn.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/wait.h>

enum { page_kib = 64, small = 8 << 20, large = 32 << 20 };

extern char **environ;

static long memory_kib(void)
{
	return __builtin_wasm_memory_size(0) * page_kib;
}

static long peak_kib(int who)
{
	struct rusage usage;

	if (getrusage(who, &usage) == -1)
		test_perror("getrusage");
	return usage.ru_maxrss;
}

static void grow(size_t size)
{
	long before = memory_kib();
	char *bytes = malloc(size);

	if (!bytes)
		test_perror("malloc");
	memset(bytes, 0x5a, size);
	__asm__ volatile("" : : "r"(bytes) : "memory");
	if (memory_kib() <= before)
		test_fail("malloc did not grow user memory");
	free(bytes);
}

static long status_kib(const char *name)
{
	char line[256];
	long value = -1;
	FILE *status = fopen("/proc/self/status", "r");

	if (!status)
		test_perror("open /proc/self/status");
	while (fgets(line, sizeof(line), status))
		if (!strncmp(line, name, strlen(name)))
			value = strtol(line + strlen(name), NULL, 10);
	fclose(status);
	return value;
}

/* Programs multiply these by their own page size, not the kernel's. */
static long pages_kib(const char *path, int field)
{
	char line[1024], *rest = line;
	FILE *file = fopen(path, "r");

	if (!file || !fgets(line, sizeof(line), file))
		test_perror(path);
	fclose(file);
	while (--field && rest)
		rest = strchr(rest + 1, ' ');
	return rest ? strtol(rest, NULL, 10) * (sysconf(_SC_PAGESIZE) / 1024) :
		      -1;
}

int main(int argc, char **argv)
{
	char *child_argv[] = { argv[0], "child", NULL };
	long child_kib;
	pid_t child;
	int status;

	if (argc > 1) {
		grow(large);
		return 0;
	}

	if (peak_kib(RUSAGE_SELF) != memory_kib())
		test_fail("ru_maxrss is not the initial memory");
	grow(small);
	if (peak_kib(RUSAGE_SELF) != memory_kib())
		test_fail("ru_maxrss did not follow growth");

	if (mkdir("/proc", 0755) == -1 && errno != EEXIST)
		test_perror("mkdir /proc");
	if (mount("proc", "/proc", "proc", 0, NULL) == -1)
		test_perror("mount /proc");
	if (status_kib("VmRSS:") != memory_kib() ||
	    status_kib("VmHWM:") != memory_kib())
		test_fail("/proc/self/status does not match user memory");
	if (pages_kib("/proc/self/stat", 24) != memory_kib())
		test_fail("/proc/self/stat does not match user memory");
	if (pages_kib("/proc/self/statm", 2) != memory_kib())
		test_fail("/proc/self/statm does not match user memory");

	if (peak_kib(RUSAGE_CHILDREN) != 0)
		test_fail("a process without children has a children's peak");
	errno = posix_spawn(&child, "/proc/self/exe", NULL, NULL, child_argv,
			    environ);
	if (errno)
		test_perror("posix_spawn");
	if (waitpid(child, &status, 0) != child || status)
		test_fail("the child failed");
	child_kib = peak_kib(RUSAGE_CHILDREN);
	if (child_kib < large / 1024 || child_kib > 2 * (large / 1024))
		test_fail("the child's peak is wrong");
	if (peak_kib(RUSAGE_SELF) != memory_kib())
		test_fail("the child changed its parent's peak");
	test_pass();
}
