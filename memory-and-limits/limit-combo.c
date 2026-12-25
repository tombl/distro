// Validation for linux#160 merged with linux#154 (holes) and linux#159 (memfd). Prints each result, fails at the end.
#define _GNU_SOURCE
#include "test.h"
#include <fcntl.h>
#include <linux/falloc.h>
#include <sys/mman.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/syscall.h>

#ifndef MFD_ALLOW_SEALING
#define MFD_ALLOW_SEALING 2U
#endif
#define K64 65536
static char block[K64];
static int failures;

static void check(const char *what, int ok)
{
	printf("%s: %s\n", ok ? "ok" : "WRONG", what);
	failures += !ok;
}
static long free_blocks(int fd)
{
	struct statvfs s;
	if (fstatvfs(fd, &s) == -1)
		test_perror("fstatvfs");
	return s.f_bavail;
}
static long total_blocks(int fd)
{
	struct statvfs s;
	if (fstatvfs(fd, &s) == -1)
		test_perror("fstatvfs");
	return s.f_blocks;
}

int main(int argc, char **argv)
{
	int fd, mfd, n = 0;

	mkdir("/tmp/s", 0755);
	if (mount("tmpfs", "/tmp/s", "tmpfs", 0, "size=1m") == -1)
		test_perror("mount");
	memset(block, 'a', sizeof(block));
	fd = open("/tmp/s/a", O_CREAT | O_RDWR, 0600);
	while (write(fd, block, K64) == K64)
		n++;
	check("a 1 MiB tmpfs takes 16 blocks, then ENOSPC", n == 16 && errno == ENOSPC && free_blocks(fd) == 0);

	if (fallocate(fd, FALLOC_FL_PUNCH_HOLE | FALLOC_FL_KEEP_SIZE, 4 * K64, 3 * K64) == -1) {
		printf("skip: punching holes: %s\n", strerror(errno));
	} else {
		char c = 1;
		int other = open("/tmp/s/b", O_CREAT | O_RDWR, 0600);

		check("punching 3 blocks frees 3 blocks", free_blocks(fd) == 3);
		check("another file can use exactly those 3", write(other, block, K64) == K64 && write(other, block, K64) == K64 &&
			write(other, block, K64) == K64 && write(other, block, 1) == -1 && errno == ENOSPC);
		check("writing into the hole of a full tmpfs is ENOSPC", pwrite(fd, block, 1, 4 * K64) == -1 && errno == ENOSPC);
		check("allocating the hole of a full tmpfs is ENOSPC", fallocate(fd, 0, 4 * K64, K64) == -1 && errno == ENOSPC);
		check("a failed write leaves the hole a hole", lseek(fd, 0, SEEK_HOLE) == 4 * K64 && lseek(fd, 4 * K64, SEEK_DATA) == 7 * K64);
		ftruncate(other, 0);
		check("part of a block gives nothing back", fallocate(fd, FALLOC_FL_PUNCH_HOLE | FALLOC_FL_KEEP_SIZE, 100, 100) == 0 && free_blocks(fd) == 3);
		check("and reads as zeros", pread(fd, &c, 1, 150) == 1 && c == 0 && pread(fd, &c, 1, 250) == 1 && c == 'a');
		check("the hole can be filled again", pwrite(fd, block, K64, 4 * K64) == K64 && free_blocks(fd) == 2);
		check("punching the same hole twice counts once", fallocate(fd, FALLOC_FL_PUNCH_HOLE | FALLOC_FL_KEEP_SIZE, 4 * K64, K64) == 0 &&
			fallocate(fd, FALLOC_FL_PUNCH_HOLE | FALLOC_FL_KEEP_SIZE, 4 * K64, K64) == 0 && free_blocks(fd) == 3);
		check("removing both files frees all", unlink("/tmp/s/a") == 0 && unlink("/tmp/s/b") == 0 && close(other) == 0 && ftruncate(fd, 0) == 0 && free_blocks(fd) == 16);
	}

	mfd = syscall(SYS_memfd_create, "x", MFD_ALLOW_SEALING);
	if (mfd == -1) {
		printf("skip: memfd_create: %s\n", strerror(errno));
	} else {
		char c = 0;
		int full = open("/tmp/s/full", O_CREAT | O_RDWR, 0600);

		while (write(full, block, K64) == K64);
		check("a memfd has no size limit", total_blocks(mfd) == 0);
		for (n = 0; n < 1024 && write(mfd, block, K64) == K64; n++);
		check("a memfd takes 64 MiB while a tmpfs is full", n == 1024);
		check("a memfd grows by ftruncate()", ftruncate(mfd, 128 << 20) == 0);
		check("F_SEAL_WRITE", fcntl(mfd, F_ADD_SEALS, F_SEAL_WRITE) == 0 && write(mfd, block, 1) == -1 && errno == EPERM);
		if (fallocate(mfd, FALLOC_FL_PUNCH_HOLE | FALLOC_FL_KEEP_SIZE, 0, K64) == -1)
			check("punching a sealed memfd is refused with EPERM", errno == EPERM || (errno == EOPNOTSUPP && printf("(not supported) ")));
		else
			check("punching a sealed memfd is refused with EPERM", 0);
		pread(mfd, &c, 1, 0);
		check("the sealed contents are intact", c == 'a');
	}
	printf("%d wrong\n", failures);
	fflush(stdout);
	return failures != 0;
}
