// SPDX-License-Identifier: MIT
// Guest half of bench-busybox.js. Keep the data and the executable in
// ramfs. Measure spawn through reap, including worker creation and exec.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;

static void fail(const char *where)
{
	fprintf(stderr, "BENCH error %s: %s\n", where, strerror(errno));
	exit(1);
}

static uint64_t now(void)
{
	struct timespec t;
	if (clock_gettime(CLOCK_MONOTONIC, &t))
		fail("clock_gettime");
	return (uint64_t)t.tv_sec * 1000000000 + t.tv_nsec;
}

static void prepare(void)
{
	static char page[65536];
	int fd = open("/seed", O_RDONLY);
	if (fd < 0 || read(fd, page, sizeof page) != sizeof page || close(fd))
		fail("reading seed");
	fd = open("/log", O_WRONLY | O_CREAT | O_TRUNC, 0600);
	if (fd < 0)
		fail("opening log");
	for (int i = 0; i < 1024; i++)
		if (write(fd, page, sizeof page) != sizeof page)
			fail("writing log");
	if (close(fd))
		fail("closing log");
}

static void verify(const char *name)
{
	static char expected[65536], actual[65536];
	int a = open(name, O_RDONLY);
	int b = open("/out", O_RDONLY);
	if (a < 0 || b < 0)
		fail("opening results");
	for (;;) {
		ssize_t n = read(a, expected, sizeof expected);
		ssize_t m = read(b, actual, sizeof actual);
		if (n < 0 || m < 0)
			fail("reading results");
		if (m != n || memcmp(expected, actual, n)) {
			fprintf(stderr, "BENCH error output differs from %s\n", name);
			exit(1);
		}
		if (!n)
			break;
	}
	if (close(a) || close(b))
		fail("closing results");
}

struct command {
	const char *name, *expected;
	char *argv[16];
};

#define QUERY "SELECT count(*),sum(id),sum(length(payload)) FROM t;"

static const struct command commands[] = {
	{ "fixed-read", "/matches", { "/rg", "-j1", "-c", "--no-mmap", "-F", "GET /search", "/log" } },
	{ "fixed-mmap", "/matches", { "/rg", "-j1", "-c", "--mmap", "-F", "GET /search", "/log" } },
	{ "regex-read", "/matches", { "/rg", "-j1", "-c", "--no-mmap", "-e", "GET /s[a-z]+ HTTP/1[.]1", "/log" } },
	{ "regex-mmap", "/matches", { "/rg", "-j1", "-c", "--mmap", "-e", "GET /s[a-z]+ HTTP/1[.]1", "/log" } },
	{ "parse", "/empty", { "/clang", "-fsyntax-only", "sqlite3.i" } },
	{ "compile", "/reference.o", { "/clang", "-O2", "-c", "sqlite3.i", "-o", "-" } },
	{ "gnu", "/matches", { "/grep", "-Fhc", "GET /search", "/log" } },
	{ "gnu8", "/many", { "/grep", "-Fhc", "GET /search",
		"/log", "/log", "/log", "/log", "/log", "/log", "/log", "/log" } },
	{ "true", "/empty", { "/busybox", "true" } },
	{ "grep", "/matches", { "/busybox", "grep", "-Fc", "GET /search", "/log" } },
	{ "wc", "/lines", { "/busybox", "wc", "-l", "/log" } },
	{ "sort", "/sorted", { "/busybox", "sort", "/shuffled" } },
	{ "gunzip", "/shuffled", { "/busybox", "gunzip", "-c", "/shuffled.gz" } },
	{ "pipe", "/matches", { "/busybox", "sh", "-c",
		"/busybox grep -F 'entry' /shuffled | /busybox wc -l" } },
	{ "sqlite", "/result", { "/sqlite3", "-batch", "/db", QUERY } },
	{ "mmap", "/mapped", { "/sqlite3", "-batch", "/db",
		"PRAGMA mmap_size=16777216;" QUERY } },
	{ 0 }
};

int main(int argc, char **argv)
{
	if (argc < 3)
		return 1;
	prepare();
	posix_spawn_file_actions_t actions;
	if ((errno = posix_spawn_file_actions_init(&actions)) ||
	    (errno = posix_spawn_file_actions_addopen(&actions, STDOUT_FILENO,
		     "/out", O_WRONLY | O_TRUNC | O_CREAT, 0600)))
		fail("redirect");
	// Preserve diagnostics outside the timed console. An error still
	// reports the tool name and wait status.
	posix_spawn_file_actions_t cc;
	if ((errno = posix_spawn_file_actions_init(&cc)) ||
	    (errno = posix_spawn_file_actions_addopen(&cc, STDOUT_FILENO,
		     "/out", O_WRONLY | O_TRUNC | O_CREAT, 0600)) ||
	    (errno = posix_spawn_file_actions_addopen(&cc, STDERR_FILENO,
		     "/warnings", O_WRONLY | O_TRUNC | O_CREAT, 0600)))
		fail("redirect clang");
	int iterations = atoi(argv[1]);
	for (int i = 0; i < iterations; i++) {
		// Rotate the starting applet to avoid always sampling in the same order.
		for (int j = 0; j < argc - 2; j++) {
			char *name = argv[2 + (i + j) % (argc - 2)];
			const struct command *cmd = commands;
			while (cmd->name && strcmp(name, cmd->name))
				cmd++;
			if (!cmd->name) {
				fprintf(stderr, "BENCH error unknown applet %s\n", name);
				return 1;
			}
			int status;
			pid_t pid;
			const posix_spawn_file_actions_t *io =
				!strcmp(cmd->argv[0], "/clang") ? &cc : &actions;
			uint64_t start = now();
			int ret = posix_spawn(&pid, cmd->argv[0], io, NULL,
					      cmd->argv, environ);
			if (ret) {
				errno = ret;
				fail("posix_spawn");
			}
			uint64_t spawned = io == &cc ? now() - start : 0;
			if (waitpid(pid, &status, 0) != pid)
				fail("waitpid");
			uint64_t elapsed = now() - start;
			if (status != 0) {
				fprintf(stderr, "BENCH error %s wait status %d\n", name, status);
				return 1;
			}
			verify(cmd->expected);
			printf("BENCH result %d %s %llu", i, name,
			       (unsigned long long)elapsed);
			if (io == &cc)
				printf(" %llu", (unsigned long long)spawned);
			putchar('\n');
			fflush(stdout);
		}
	}
	posix_spawn_file_actions_destroy(&cc);
	posix_spawn_file_actions_destroy(&actions);
	puts("BENCH done");
	fflush(stdout);
	for (;;)
		pause();
}
