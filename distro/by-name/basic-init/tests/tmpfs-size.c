#include "test.h"

#include <fcntl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/sysinfo.h>

/*
 * Without an MMU, tmpfs is ramfs. It must still keep to tmpfs's size limit:
 * killing processes frees no file, so a guest whose files fill its memory
 * cannot recover.
 */

static char block[64 * 1024];

static void mount_at(const char *path, const char *type, const char *options)
{
	if (mkdir(path, 0755) == -1 && errno != EEXIST)
		test_perror("mkdir");
	if (mount(type, path, type, 0, options) == -1)
		test_perror("mount");
}

static struct statvfs stat_of(const char *path)
{
	struct statvfs stat;

	if (statvfs(path, &stat) == -1)
		test_perror("statvfs");
	return stat;
}

static unsigned long long size_of(const char *path)
{
	struct statvfs stat = stat_of(path);

	return (unsigned long long)stat.f_blocks * stat.f_frsize;
}

/* Returns how many bytes fit before ENOSPC. */
static size_t fill(const char *path)
{
	int fd = open(path, O_CREAT | O_WRONLY | O_TRUNC, 0644);
	size_t written = 0;
	ssize_t n;

	if (fd == -1)
		test_perror("creating a file");
	while ((n = write(fd, block, sizeof(block))) > 0) {
		written += n;
		if (written > 64 << 20)
			test_fail("a full tmpfs takes more data");
	}
	if (n != -1 || errno != ENOSPC)
		test_perror("writing to a full tmpfs");
	if (posix_fallocate(fd, written, sizeof(block)) != ENOSPC)
		test_fail("fallocate() on a full tmpfs did not fail with ENOSPC");
	if (close(fd) == -1)
		test_perror("close");
	return written;
}

int main(void)
{
	const size_t limit = 3 << 20;
	struct sysinfo memory;
	unsigned long long half, size;
	int fd;

	if (sysinfo(&memory) == -1)
		test_perror("sysinfo");
	half = (unsigned long long)memory.totalram * memory.mem_unit / 2;

	mount_at("/tmp/default", "tmpfs", NULL);
	size = size_of("/tmp/default");
	/* memory the kernel has released since boot counts too */
	if (size < half * 9 / 10 || size > half * 11 / 10)
		test_fail("the default size is not half of memory");
	mount_at("/tmp/percent", "tmpfs", "size=25%");
	size = size_of("/tmp/percent");
	if (size < half * 9 / 20 || size > half * 11 / 20)
		test_fail("size=25% is not a quarter of memory");
	mount_at("/tmp/ramfs", "ramfs", NULL);
	if (size_of("/tmp/ramfs") != 0)
		test_fail("ramfs has a size limit");
	if (mount("tmpfs", "/tmp/default", "tmpfs", 0, "size=lots") != -1 ||
	    errno != EINVAL)
		test_fail("an invalid size was accepted");

	mount_at("/tmp/small", "tmpfs", "size=3m");
	if (size_of("/tmp/small") != limit)
		test_fail("size=3m is not 3 MiB");
	if (fill("/tmp/small/a") != limit)
		test_fail("a 3 MiB tmpfs does not hold 3 MiB");
	if (stat_of("/tmp/small").f_bavail != 0)
		test_fail("a full tmpfs has space left");

	/* What a file gives back, another can use: all of it, then a part. */
	if (unlink("/tmp/small/a") == -1)
		test_perror("unlink");
	if (fill("/tmp/small/b") != limit)
		test_fail("removing a file did not free its space");
	if (truncate("/tmp/small/b", 1 << 20) == -1)
		test_perror("truncate");
	if (fill("/tmp/small/c") != limit - (1 << 20))
		test_fail("truncating a file did not free its space");

	/* Writing over data that is there needs no space. */
	fd = open("/tmp/small/b", O_WRONLY);
	if (fd == -1 || write(fd, block, sizeof(block)) != sizeof(block))
		test_perror("overwriting on a full tmpfs");
	test_pass();
}
