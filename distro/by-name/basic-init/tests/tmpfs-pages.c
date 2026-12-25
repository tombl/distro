#include "test.h"
#include <fcntl.h>
#include <sys/mount.h>
#include <sys/statfs.h>
/* Throwaway: tmpfs's page accounting over holes, eviction, truncation and the limit. */
static long used(void)
{
	struct statfs s;
	if (statfs("/tmp", &s) == -1)
		test_perror("statfs");
	return s.f_blocks - s.f_bfree;
}
static void show(const char *what, long want)
{
	printf("%s: %ld pages used, expected %ld\n", what, used(), want);
	fflush(stdout);
	if (used() != want)
		test_fail(what);
}
int main(void)
{
	static char buf[65536];
	int fd, drop, i;

	if (mount("proc", "/proc", "proc", 0, NULL) == -1 && errno != EBUSY)
		test_perror("mount /proc");
	if (mount("tmpfs", "/tmp", "tmpfs", 0, "size=1m") == -1)
		test_perror("mount /tmp");
	show("empty", 0);
	fd = open("/tmp/a", O_RDWR | O_CREAT, 0600);
	if (ftruncate(fd, 8 * 65536) == -1)
		test_perror("ftruncate");
	if (pwrite(fd, "data", 4, 0) != 4)
		test_perror("pwrite");
	show("one written page", 1);
	for (i = 1; i < 8; i++)
		if (pread(fd, buf, sizeof(buf), i * 65536) != sizeof(buf))
			test_perror("pread");
	show("seven holes read", 8);
	drop = open("/proc/sys/vm/drop_caches", O_WRONLY);
	if (drop == -1)
		test_perror("drop_caches");
	if (write(drop, "1", 1) != 1)
		test_perror("write drop_caches");
	show("clean pages dropped", 1);
	if (pread(fd, buf, 4, 0) != 4 || memcmp(buf, "data", 4))
		test_fail("written data lost");
	if (pwrite(fd, "x", 1, 3 * 65536) != 1)
		test_perror("pwrite");
	show("a dropped hole written", 2);
	if (ftruncate(fd, 65536) == -1)
		test_perror("truncate");
	show("truncated", 1);
	for (i = 1; pwrite(fd, buf, sizeof(buf), i * 65536) == sizeof(buf); i++)
		;
	if (errno != ENOSPC)
		test_perror("fill");
	show("full", 16);
	close(fd);
	unlink("/tmp/a");
	show("deleted", 0);
	if (umount("/tmp") == -1)
		test_perror("umount");
	test_pass();
}
