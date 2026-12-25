#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <linux/loop.h>
#include <spawn.h>
#include <sys/ioctl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <unistd.h>

#define SIZE 65536

static char *out, *in;

/* Writes a file through O_DIRECT and reads it back, both with and without. */
static void check(const char *path)
{
	struct iovec parts[2];
	int fd = open(path, O_RDWR | O_CREAT | O_DIRECT | O_CLOEXEC, 0600);

	if (fd == -1)
		test_perror(path);
	if (pwrite(fd, out, SIZE, 0) != SIZE)
		test_perror("pwrite with O_DIRECT");
	parts[0] = (struct iovec){ out, 4096 };
	parts[1] = (struct iovec){ out + 4096, 4096 };
	if (pwritev(fd, parts, 2, SIZE) != 8192)
		test_perror("pwritev with O_DIRECT");
	if (fsync(fd) == -1)
		test_perror("fsync");

	memset(in, 0, SIZE);
	if (pread(fd, in, SIZE, 0) != SIZE)
		test_perror("pread with O_DIRECT");
	if (memcmp(in, out, SIZE) != 0)
		test_fail("O_DIRECT read back the wrong data");
	close(fd);

	fd = open(path, O_RDWR | O_CLOEXEC);
	if (fd == -1)
		test_perror(path);
	memset(in, 0, SIZE);
	if (pread(fd, in, 8192, SIZE) != 8192)
		test_perror("pread");
	if (memcmp(in, out, 8192) != 0)
		test_fail("a buffered read found the wrong data");
	/* fcntl() can also turn it on. */
	if (fcntl(fd, F_SETFL, O_DIRECT) == -1)
		test_perror("F_SETFL");
	if (pread(fd, in, SIZE, 0) != SIZE)
		test_perror("pread after F_SETFL");
	close(fd);
}

static void format(const char *device)
{
	char *arguments[] = { "mkfs.ext2", (char *)device, NULL };
	int status;
	pid_t pid;

	errno = posix_spawn(&pid, "/bin/mkfs.ext2", NULL, NULL, arguments, NULL);
	if (errno != 0)
		test_perror("posix_spawn mkfs.ext2");
	if (waitpid(pid, &status, 0) == -1)
		test_perror("waitpid");
	if (status != 0)
		test_fail("mkfs.ext2 failed");
}

/* A loop device does direct I/O of its own, on the kernel's pages. */
static void check_loop(const char *path)
{
	struct loop_config config = { .info.lo_flags = LO_FLAGS_DIRECT_IO };
	int loop = open("/dev/loop0", O_RDWR | O_CLOEXEC);

	if (loop == -1)
		test_perror("/dev/loop0");
	config.fd = open(path, O_RDWR | O_CLOEXEC);
	if (config.fd == -1)
		test_perror(path);
	if (ioctl(loop, LOOP_CONFIGURE, &config) == -1)
		test_perror("LOOP_CONFIGURE");
	memset(in, 0, SIZE);
	if (pread(loop, in, SIZE, 0) != SIZE)
		test_perror("pread a loop device");
	if (memcmp(in, out, SIZE) != 0)
		test_fail("a loop device read the wrong data");
	if (pwrite(loop, out, 4096, 4096) != 4096 || fsync(loop) == -1)
		test_perror("pwrite a loop device");
	if (pread(config.fd, in, 4096, 4096) != 4096 || memcmp(in, out, 4096) != 0)
		test_fail("a loop device wrote the wrong data");
	if (ioctl(loop, LOOP_CLR_FD) == -1)
		test_perror("LOOP_CLR_FD");
	close(config.fd);
	close(loop);
}

int main(void)
{
	if (posix_memalign((void **)&out, 4096, SIZE) != 0 ||
	    posix_memalign((void **)&in, 4096, SIZE) != 0)
		test_fail("posix_memalign");
	for (int i = 0; i < SIZE; i++)
		out[i] = i * 7 + (i >> 8);

	if (mount("devtmpfs", "/dev", "devtmpfs", 0, NULL) == -1)
		test_perror("mount /dev");
	format("/dev/vda");
	if (mkdir("/disk", 0700) == -1)
		test_perror("mkdir /disk");
	if (mount("/dev/vda", "/disk", "ext2", 0, NULL) == -1)
		test_perror("mount /dev/vda");
	check("/disk/file");
	if (umount("/disk") == -1)
		test_perror("umount /disk");
	/* A partition tool or a database opens the disk itself. */
	check("/dev/vda");

	if (mount("tmpfs", "/tmp", "tmpfs", 0, NULL) == -1)
		test_perror("mount /tmp");
	check("/tmp/file");
	check_loop("/tmp/file");

	test_pass();
}
