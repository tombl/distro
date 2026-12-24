#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>

/*
 * The kernel keeps programs compiled, by what identifies their contents. This
 * writes copies of itself that differ in one byte, and checks that each run is
 * of the bytes that the file has then, whatever its times say. It also checks
 * how long the kernel keeps them, and that a busy cpu does not hold them up.
 */
#define MARK "exec-cache version "
#define PROGRAM "/tmp/exec-cache/program"
#define OTHER_PROGRAM "/tmp/exec-cache/other"
#define PARAMETER(name) "/sys/module/chunk/parameters/" name

static const volatile char version[] = MARK "A";
static char *image, *digit;
static size_t size;

static void write_program(const char *path, char value)
{
	int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0755);

	if (fd < 0)
		test_perror(path);
	*digit = value;
	for (size_t done = 0; done < size;) {
		ssize_t n = write(fd, image + done, size - done);

		if (n <= 0)
			test_perror(path);
		done += n;
	}
	close(fd);
}

static pid_t start(char *path, char *what)
{
	char *argv[] = { path, what, NULL }, *envp[] = { NULL };
	pid_t pid;

	errno = posix_spawn(&pid, path, NULL, NULL, argv, envp);
	if (errno)
		test_perror("posix_spawn");
	return pid;
}

static int wait_for(pid_t pid)
{
	int status;

	if (waitpid(pid, &status, 0) != pid)
		test_perror("waitpid");
	return status;
}

static void expect_version(char value, const char *what)
{
	int status = wait_for(start(PROGRAM, "version"));
	char message[128];

	if (WIFEXITED(status) && WEXITSTATUS(status) == value)
		return;
	snprintf(message, sizeof(message), "%s: status %#x, want version %c",
		 what, status, value);
	test_fail(message);
}

static unsigned long cache_hits(void)
{
	FILE *file = fopen(PARAMETER("cache_hits"), "r");
	unsigned long hits;

	if (!file || fscanf(file, "%lu", &hits) != 1)
		test_perror("cache_hits");
	fclose(file);
	return hits;
}

static void set_parameter(const char *path, const char *value)
{
	int fd = open(path, O_WRONLY);

	if (fd < 0 || write(fd, value, strlen(value)) != (ssize_t)strlen(value))
		test_perror(path);
	close(fd);
}

static bool is_cached(char *path)
{
	unsigned long hits = cache_hits();

	wait_for(start(path, "version"));
	return cache_hits() > hits;
}

static void stop(pid_t pid)
{
	kill(pid, SIGKILL);
	wait_for(pid);
}

/* Dropping a program that runs would free nothing, so that is not counted. */
static void test_full(void)
{
	pid_t pid;

	write_program(PROGRAM, 'A');
	write_program(OTHER_PROGRAM, 'B');
	set_parameter(PARAMETER("cache_entries"), "1");
	pid = start(PROGRAM, "wait");
	is_cached(OTHER_PROGRAM);
	if (!is_cached(PROGRAM))
		test_fail("a program that runs left the cache when it was full");
	if (!is_cached(OTHER_PROGRAM))
		test_fail("a program that runs took the place of another");
	stop(pid);
	if (is_cached(OTHER_PROGRAM))
		test_fail("the cache kept more programs than it may");
	set_parameter(PARAMETER("cache_entries"), "64");
}

static void test_idle(void)
{
	pid_t pid;

	/* This counts from the next program that finishes. */
	set_parameter(PARAMETER("cache_idle_secs"), "1");
	pid = start(PROGRAM, "wait");
	is_cached(OTHER_PROGRAM);
	sleep(3);
	if (!is_cached(PROGRAM))
		test_fail("a program that runs left the cache when it was idle");
	stop(pid);
	sleep(3);
	if (is_cached(PROGRAM))
		test_fail("a program that finished stayed in the cache");
	set_parameter(PARAMETER("cache_idle_secs"), "300");
}

static void use_cpu(int cpu)
{
	cpu_set_t set;

	CPU_ZERO(&set);
	CPU_SET(cpu, &set);
	if (sched_setaffinity(0, sizeof(set), &set) != 0)
		test_perror("sched_setaffinity");
}

static atomic_int computing, stop_computing;

/* Makes no system calls, for some seconds at most. */
static void *compute(void *cpu)
{
	use_cpu((intptr_t)cpu);
	computing = 1;
	for (long i = 0; i < 2000000000 && !stop_computing; i++)
		;
	computing = 0;
	return NULL;
}

/*
 * The second run of a program needs the page to have it from the first, which
 * takes an interrupt. A cpu that computes takes none.
 */
static void test_busy_cpu(void)
{
	cpu_set_t all;

	sched_getaffinity(0, sizeof(all), &all);
	if (CPU_COUNT(&all) != 2)
		test_fail("this needs two cpus");
	for (intptr_t cpu = 0; cpu < 2; cpu++) {
		pthread_t thread;

		use_cpu(!cpu);
		write_program(PROGRAM, 'C' + cpu);
		if (pthread_create(&thread, NULL, compute, (void *)cpu) != 0)
			test_fail("pthread_create");
		while (!computing)
			usleep(1000);
		for (int run = 0; run < 2; run++)
			expect_version('C' + cpu, "beside a busy cpu");
		if (!computing)
			test_fail("a program waited for a cpu that computes");
		stop_computing = 1;
		pthread_join(thread, NULL);
		stop_computing = 0;
	}
	sched_setaffinity(0, sizeof(all), &all);
}

static void test_filesystem(const char *type)
{
	const struct timespec tick = { .tv_nsec = 30000000 };
	struct stat before, after;
	unsigned long hits;
	int tries = 0;

	/* Many versions within a clock tick. */
	for (int i = 0; i < 40; i++) {
		write_program(PROGRAM, 'A' + i % 2);
		for (int run = 0; run < 2; run++)
			expect_version('A' + i % 2, type);
	}

	/* A version whose times and size are those of the last one. */
	write_program(PROGRAM, 'A');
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
		write_program(PROGRAM, 'B');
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

	if (argc > 1 && strcmp(argv[1], "wait") == 0)
		pause();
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
	test_full();
	test_idle();
	test_busy_cpu();
	test_filesystem("the root filesystem");
	if (mount("tmp", "/tmp/exec-cache", "tmpfs", 0, NULL) != 0)
		test_perror("mount tmpfs");
	test_filesystem("tmpfs");
	test_pass();
}
