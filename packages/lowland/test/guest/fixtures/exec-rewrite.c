#define _GNU_SOURCE

#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

/*
 * `exec-rewrite <path>` writes two versions of itself to <path> in turn, which
 * differ in one byte, and runs each at once. The writes are so close together
 * that a coarse clock can give both the same times. Exits 0 if every run was
 * of the version just written.
 *
 * `exec-rewrite` exits with its version.
 */

#define ROUNDS 30
/* The exec cache may hold an image from its second run. */
#define RUNS 3

#define MARK "exec-rewrite version "
static const volatile char version[] = MARK "A";

extern char **environ;

static _Noreturn void fail(const char *what)
{
	perror(what);
	exit(2);
}

static char *read_self(size_t *size)
{
	int fd = open("/proc/self/exe", O_RDONLY);
	struct stat st;
	size_t done = 0;
	char *image;

	if (fd < 0 || fstat(fd, &st))
		fail("/proc/self/exe");
	*size = st.st_size;
	image = malloc(*size);
	if (!image)
		fail("malloc");
	while (done < *size) {
		ssize_t n = read(fd, image + done, *size - done);

		if (n <= 0)
			fail("read");
		done += n;
	}
	close(fd);
	return image;
}

static void write_image(const char *path, const char *image, size_t size)
{
	int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0755);

	if (fd < 0)
		fail(path);
	while (size) {
		ssize_t n = write(fd, image, size);

		if (n <= 0)
			fail("write");
		image += n;
		size -= n;
	}
	close(fd);
}

static int run(char *path)
{
	char *argv[] = { path, NULL };
	int status;
	pid_t pid;

	errno = posix_spawn(&pid, path, NULL, NULL, argv, environ);
	if (errno)
		fail("posix_spawn");
	if (waitpid(pid, &status, 0) != pid)
		fail("waitpid");
	return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

int main(int argc, char **argv)
{
	size_t mark = strlen(MARK), size;
	char *image, *at;
	int stale = 0;

	if (argc != 2)
		return version[mark];

	image = read_self(&size);
	at = memmem(image, size, (const char *)version, sizeof(version));
	if (!at)
		fail("no version in the image");
	for (int round = 0; round < 2 * ROUNDS; round++) {
		at[mark] = round % 2 ? 'B' : 'A';
		write_image(argv[1], image, size);
		for (int i = 0; i < RUNS; i++)
			stale += run(argv[1]) != at[mark];
	}
	printf("%d of %d runs were of an old version\n", stale,
	       2 * ROUNDS * RUNS);
	return stale != 0;
}
