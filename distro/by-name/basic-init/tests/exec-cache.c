#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <spawn.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>

/*
 * The kernel keeps programs compiled, by what identifies their contents. This
 * writes copies of itself that differ in one byte, and checks that each run is
 * of the bytes that the file has then, whatever its times say.
 */
#define MARK "exec-cache version "
#define PROGRAM "/tmp/exec-cache/program"
#define HITS "/sys/module/chunk/parameters/cache_hits"

static const volatile char version[] = MARK "A";
static char *image, *digit;
static size_t size;

static void write_version(char value)
{
	int fd = open(PROGRAM, O_WRONLY | O_CREAT | O_TRUNC, 0755);

	if (fd < 0)
		test_perror("open " PROGRAM);
	*digit = value;
	for (size_t done = 0; done < size;) {
		ssize_t n = write(fd, image + done, size - done);

		if (n <= 0)
			test_perror("write " PROGRAM);
		done += n;
	}
	close(fd);
}

static void expect_version(char value, const char *what)
{
	char *argv[] = { PROGRAM, "version", NULL }, *envp[] = { NULL };
	char message[128];
	int status;
	pid_t pid;

	errno = posix_spawn(&pid, PROGRAM, NULL, NULL, argv, envp);
	if (errno)
		test_perror("posix_spawn");
	if (waitpid(pid, &status, 0) != pid)
		test_perror("waitpid");
	if (WIFEXITED(status) && WEXITSTATUS(status) == value)
		return;
	snprintf(message, sizeof(message), "%s: status %#x, want version %c",
		 what, status, value);
	test_fail(message);
}

static unsigned long cache_hits(void)
{
	FILE *file = fopen(HITS, "r");
	unsigned long hits;

	if (!file || fscanf(file, "%lu", &hits) != 1)
		test_perror(HITS);
	fclose(file);
	return hits;
}

static void test_filesystem(const char *type)
{
	const struct timespec tick = { .tv_nsec = 30000000 };
	struct stat before, after;
	unsigned long hits;
	int tries = 0;

	/* Many versions within a clock tick. */
	for (int i = 0; i < 40; i++) {
		write_version('A' + i % 2);
		for (int run = 0; run < 2; run++)
			expect_version('A' + i % 2, type);
	}

	/* A version whose times and size are those of the last one. */
	write_version('A');
	if (stat(PROGRAM, &before) != 0)
		test_perror("stat");
	nanosleep(&tick, NULL);
	hits = cache_hits();
	for (int run = 0; run < 3; run++)
		expect_version('A', type);
	if (cache_hits() < hits + 2)
		test_fail("a program that ran before was compiled again");
	do {
		if (clock_settime(CLOCK_REALTIME, &before.st_ctim) != 0)
			test_perror("clock_settime");
		write_version('B');
		if (stat(PROGRAM, &after) != 0)
			test_perror("stat");
	} while ((before.st_ctim.tv_sec != after.st_ctim.tv_sec ||
		  before.st_ctim.tv_nsec != after.st_ctim.tv_nsec) &&
		 tries++ < 100);
	nanosleep(&tick, NULL);
	expect_version('B', "a version with the same times");
}

int main(int argc, char **argv)
{
	struct stat st;
	int fd;

	if (argc > 1)
		return version[strlen(MARK)];

	mkdir("/proc", 0555);
	mkdir("/sys", 0555);
	if (mount("proc", "/proc", "proc", 0, NULL) == -1 && errno != EBUSY)
		test_perror("mount /proc");
	if (mount("sysfs", "/sys", "sysfs", 0, NULL) == -1 && errno != EBUSY)
		test_perror("mount /sys");

	fd = open("/proc/self/exe", O_RDONLY);
	if (fd < 0 || fstat(fd, &st) != 0)
		test_perror("/proc/self/exe");
	size = st.st_size;
	image = malloc(size);
	for (size_t done = 0; done < size;) {
		ssize_t n = read(fd, image + done, size - done);

		if (n <= 0)
			test_perror("read /proc/self/exe");
		done += n;
	}
	close(fd);
	digit = memmem(image, size, (const char *)version, sizeof(version));
	if (!digit)
		test_fail("no version in the program");
	digit += strlen(MARK);

	mkdir("/tmp", 0755);
	mkdir("/tmp/exec-cache", 0755);
	test_filesystem("the root filesystem");
	if (mount("tmp", "/tmp/exec-cache", "tmpfs", 0, NULL) != 0)
		test_perror("mount tmpfs");
	test_filesystem("tmpfs");
	test_pass();
}
