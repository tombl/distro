#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <linux/fs.h>
#include <stdint.h>
#include <sys/ioctl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <unistd.h>

/* Without an MMU tmpfs is ramfs, which lacks some of what programs expect. */

static int create(const char *path)
{
	int fd = open(path, O_RDWR | O_CREAT | O_EXCL | O_CLOEXEC, 0600);

	if (fd == -1)
		test_perror(path);
	return fd;
}

static void set_flags(int fd, int flags)
{
	const uint64_t shown = STATX_ATTR_IMMUTABLE | STATX_ATTR_APPEND;
	struct statx attributes;
	int now = -1;

	if (ioctl(fd, FS_IOC_SETFLAGS, &flags) == -1)
		test_perror("FS_IOC_SETFLAGS");
	if (ioctl(fd, FS_IOC_GETFLAGS, &now) == -1)
		test_perror("FS_IOC_GETFLAGS");
	if (now != flags)
		test_fail("FS_IOC_GETFLAGS returned other flags than were set");

	if (statx(fd, "", AT_EMPTY_PATH, STATX_BASIC_STATS, &attributes) == -1)
		test_perror("statx");
	if ((attributes.stx_attributes_mask & shown) != shown)
		test_fail("statx() does not know the flags");
	if (!(attributes.stx_attributes & STATX_ATTR_IMMUTABLE) != !(flags & FS_IMMUTABLE_FL) ||
	    !(attributes.stx_attributes & STATX_ATTR_APPEND) != !(flags & FS_APPEND_FL))
		test_fail("statx() returned other flags than were set");
}

static void check_flags(void)
{
	int flags = FS_NODUMP_FL;
	int fd = create("/tmp/flags");

	set_flags(fd, 0);
	set_flags(fd, FS_IMMUTABLE_FL);
	errno = 0;
	if (unlink("/tmp/flags") != -1 || errno != EPERM)
		test_fail("an immutable file could be removed");
	errno = 0;
	if (open("/tmp/flags", O_WRONLY) != -1 || errno != EPERM)
		test_fail("an immutable file could be opened for writing");
	set_flags(fd, FS_APPEND_FL);
	errno = 0;
	if (open("/tmp/flags", O_WRONLY) != -1 || errno != EPERM)
		test_fail("an append-only file could be opened to overwrite it");
	close(open("/tmp/flags", O_WRONLY | O_APPEND));
	set_flags(fd, 0);
	/* There is no place to keep this one. */
	errno = 0;
	if (ioctl(fd, FS_IOC_SETFLAGS, &flags) != -1 || errno != EOPNOTSUPP)
		test_fail("the nodump flag did not fail with EOPNOTSUPP");
	if (unlink("/tmp/flags") == -1)
		test_perror("unlink");
	close(fd);
}

static void check_leases(void)
{
	int fd = create("/tmp/lease");

	if (fcntl(fd, F_SETLEASE, F_WRLCK) == -1)
		test_perror("F_SETLEASE");
	if (fcntl(fd, F_GETLEASE) != F_WRLCK)
		test_fail("F_GETLEASE did not return the lease");
	if (fcntl(fd, F_SETLEASE, F_UNLCK) == -1)
		test_perror("F_SETLEASE with F_UNLCK");
	close(fd);
}

static void check_holes(void)
{
	const off_t page = sysconf(_SC_PAGESIZE);
	char byte = 'x';
	int fd = create("/tmp/holes");

	if (pwrite(fd, &byte, 1, 0) != 1 || pwrite(fd, &byte, 1, 3 * page) != 1)
		test_perror("pwrite");
	if (lseek(fd, 0, SEEK_HOLE) != page)
		test_fail("SEEK_HOLE did not find the hole");
	if (lseek(fd, page, SEEK_DATA) != 3 * page)
		test_fail("SEEK_DATA did not skip the hole");
	if (lseek(fd, 3 * page, SEEK_HOLE) != 3 * page + 1)
		test_fail("SEEK_HOLE did not find the end of the file");
	errno = 0;
	if (lseek(fd, 4 * page, SEEK_DATA) != -1 || errno != ENXIO)
		test_fail("SEEK_DATA past the end did not fail with ENXIO");

	if (fallocate(fd, FALLOC_FL_PUNCH_HOLE | FALLOC_FL_KEEP_SIZE, 0, page) == -1)
		test_perror("FALLOC_FL_PUNCH_HOLE");
	if (lseek(fd, 0, SEEK_DATA) != 3 * page)
		test_fail("punching a hole left the data");
	if (pread(fd, &byte, 1, 0) != 1 || byte != 0)
		test_fail("a hole did not read as zero");
	if (lseek(fd, 0, SEEK_END) != 3 * page + 1)
		test_fail("punching a hole changed the size");
	close(fd);
}

int main(void)
{
	if (mount("tmpfs", "/tmp", "tmpfs", 0, NULL) == -1)
		test_perror("mount /tmp");
	check_flags();
	check_leases();
	check_holes();
	test_pass();
}
