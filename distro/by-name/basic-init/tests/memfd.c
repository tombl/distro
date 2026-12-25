#define _GNU_SOURCE
#include "test.h"

#include <asm/unistd.h>
#include <fcntl.h>
#include <linux/memfd.h>
#include <signal.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/wait.h>

/*
 * There is no mmap(), so programs share a memfd with read() and write(). musl
 * hides its declaration of memfd_create() here, hence the raw system call.
 */
enum { stack_size = 64 * 1024 };

static int create(unsigned int flags)
{
	int fd = syscall(__NR_memfd_create, "test", flags | MFD_CLOEXEC);

	if (fd == -1)
		test_perror("memfd_create");
	return fd;
}

static void expect_size(int fd, off_t size)
{
	struct stat st;

	if (fstat(fd, &st) == -1)
		test_perror("fstat");
	if (st.st_size != size)
		test_fail("a memfd has the wrong size");
}

static void expect_data(int fd, off_t offset, const char *want, size_t size)
{
	char got[16];

	if (pread(fd, got, size, offset) != (ssize_t)size)
		test_fail("a read from a memfd fell short");
	if (memcmp(got, want, size) != 0)
		test_fail("a memfd has the wrong contents");
}

static void seal(int fd, int seals)
{
	if (fcntl(fd, F_ADD_SEALS, seals) == -1)
		test_perror("F_ADD_SEALS");
}

static void expect_error(long result, int error, const char *operation)
{
	char message[128];

	if (result == -1 && errno == error)
		return;
	snprintf(message, sizeof(message), "%s: %s, not %s", operation,
		 result == -1 ? strerror(errno) : "worked", strerror(error));
	test_fail(message);
}

static int other_process(void *arg)
{
	int fd = *(int *)arg;

	expect_data(fd, 0, "parent", 6);
	return pwrite(fd, "child!", 6, 0) == 6 ? 0 : 1;
}

static void contents(void)
{
	static const char zeros[8];
	int fd = create(0);
	char byte;

	expect_size(fd, 0);
	if (ftruncate(fd, 100000) == -1)
		test_perror("grow a memfd");
	expect_size(fd, 100000);
	expect_data(fd, 99992, zeros, sizeof(zeros));
	if (pwrite(fd, "across", 6, 65533) != 6)
		test_perror("write to a memfd");
	expect_data(fd, 65533, "across", 6);
	if (pread(fd, &byte, 1, 100000) != 0)
		test_fail("a read past the end of a memfd returned data");
	if (ftruncate(fd, 10) == -1)
		test_perror("shrink a memfd");
	expect_size(fd, 10);
	close(fd);
}

static void sharing(void)
{
	char *stack = malloc(stack_size);
	int fd = create(0), status;
	pid_t pid;

	if (!stack)
		test_perror("malloc");
	if (pwrite(fd, "parent", 6, 0) != 6)
		test_perror("write to a memfd");
	pid = clone(other_process, stack + stack_size, SIGCHLD, &fd);
	if (pid == -1)
		test_perror("clone");
	if (waitpid(pid, &status, 0) != pid)
		test_perror("waitpid");
	if (!WIFEXITED(status) || WEXITSTATUS(status) != 0)
		test_fail("another process couldn't use the memfd");
	expect_data(fd, 0, "child!", 6);
	free(stack);
	close(fd);
}

static void seals(void)
{
	int fd = create(MFD_ALLOW_SEALING);

	if (pwrite(fd, "sealed", 6, 0) != 6)
		test_perror("write to a memfd");
	if (fcntl(fd, F_GET_SEALS) != 0)
		test_fail("a new memfd has seals");

	seal(fd, F_SEAL_SHRINK);
	expect_error(ftruncate(fd, 3), EPERM, "shrink with F_SEAL_SHRINK");
	if (ftruncate(fd, 8) == -1)
		test_perror("grow with F_SEAL_SHRINK");

	seal(fd, F_SEAL_GROW);
	expect_error(ftruncate(fd, 9), EPERM, "grow with F_SEAL_GROW");
	expect_error(fallocate(fd, 0, 0, 9), EPERM, "allocate with F_SEAL_GROW");
	expect_error(pwrite(fd, "x", 1, 8), EPERM, "append with F_SEAL_GROW");
	if (pwrite(fd, "S", 1, 0) != 1)
		test_perror("write with F_SEAL_GROW");

	seal(fd, F_SEAL_WRITE);
	expect_error(pwrite(fd, "x", 1, 0), EPERM, "write with F_SEAL_WRITE");
	expect_data(fd, 0, "Sealed", 6);
	expect_size(fd, 8);

	seal(fd, F_SEAL_SEAL);
	expect_error(fcntl(fd, F_ADD_SEALS, F_SEAL_FUTURE_WRITE), EPERM,
		     "seal with F_SEAL_SEAL");
	if (fcntl(fd, F_GET_SEALS) !=
	    (F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_WRITE | F_SEAL_SEAL))
		test_fail("a memfd has the wrong seals");
	close(fd);

	/* Without MFD_ALLOW_SEALING, a memfd starts with F_SEAL_SEAL. */
	fd = create(0);
	expect_error(fcntl(fd, F_ADD_SEALS, F_SEAL_WRITE), EPERM,
		     "seal without MFD_ALLOW_SEALING");
	close(fd);

	if (mount("tmpfs", "/tmp", "tmpfs", 0, NULL) == -1)
		test_perror("mount /tmp");
	fd = open("/tmp/ordinary", O_RDWR | O_CREAT | O_CLOEXEC, 0600);
	if (fd == -1)
		test_perror("/tmp/ordinary");
	expect_error(fcntl(fd, F_ADD_SEALS, F_SEAL_WRITE), EPERM,
		     "seal an ordinary file");
	close(fd);
}

int main(void)
{
	contents();
	sharing();
	seals();
	test_pass();
}
