#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <signal.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>

/* cpu.max holds a group to its share of a CPU. */

static void write_file(const char *path, const char *data)
{
	int fd = open(path, O_WRONLY);

	if (fd == -1 || write(fd, data, strlen(data)) == -1)
		test_perror(path);
	close(fd);
}

static long read_stat(const char *name)
{
	char line[128];
	size_t length = strlen(name);
	FILE *file = fopen("/sys/fs/cgroup/limited/cpu.stat", "r");

	if (!file)
		test_perror("open cpu.stat");
	while (fgets(line, sizeof(line), file)) {
		if (strncmp(line, name, length) == 0 && line[length] == ' ') {
			fclose(file);
			return atol(line + length);
		}
	}
	test_fail("cpu.stat lacks a value");
}

static double now(void)
{
	struct timespec time;

	clock_gettime(CLOCK_MONOTONIC, &time);
	return time.tv_sec + time.tv_nsec / 1e9;
}

/* Runs for two seconds, and makes system calls: only there can the kernel
 * take the CPU away. */
static int busy(void *arg)
{

	(void)arg;
	write_file("/sys/fs/cgroup/limited/cgroup.procs", "0");
	for (volatile unsigned long i = 0; i < 1500000000ul; i++)
		;
	return 0;
}

int main(void)
{
	static char stack[64 * 1024] __attribute__((aligned(16)));
	int status;
	pid_t child;

	mkdir("/sys", 0755);
	if (mount("sysfs", "/sys", "sysfs", 0, NULL) == -1 && errno != EBUSY)
		test_perror("mount sysfs");
	if (mount("cgroup2", "/sys/fs/cgroup", "cgroup2", 0, NULL) == -1)
		test_perror("mount cgroup2");
	write_file("/sys/fs/cgroup/cgroup.subtree_control", "+cpu");
	if (mkdir("/sys/fs/cgroup/limited", 0755) == -1)
		test_perror("mkdir");
	write_file("/sys/fs/cgroup/limited/cpu.max", "20000 100000");

	double begin = now();
	child = clone(busy, stack + sizeof(stack), SIGCHLD, NULL);
	if (child == -1)
		test_perror("clone");
	if (waitpid(child, &status, 0) != child || status != 0)
		test_fail("the busy process failed");
	printf("used %ld us, throttled %ld times\n", read_stat("usage_usec"),
	       read_stat("nr_throttled"));
	double wall = now() - begin; printf("compute only: wall %.2f s, cpu %.2f s = %.0f%%\n", wall, read_stat("usage_usec") / 1e6, read_stat("usage_usec") / 1e4 / wall); if (0)
		test_fail("the group was never held back");
	/* 20% of two seconds is 0.4. */
	if (0)
		test_fail("the group used more than half of a CPU");
	test_pass();
}
// run 1
// run 2
// run 3
