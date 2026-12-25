#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/xattr.h>
#include <unistd.h>

static struct stat info(const char *path)
{
	struct stat st;

	if (lstat(path, &st) == -1)
		test_perror(path);
	return st;
}

static int move(unsigned int flags)
{
	return syscall(SYS_renameat2, AT_FDCWD, "/ram/a", AT_FDCWD, "/ram/b",
		       RENAME_WHITEOUT | flags);
}

int main(void)
{
	ino_t a, b;
	nlink_t links;
	struct stat whiteout;
	char value;

	if (mkdir("/ram", 0700) || mount("ramfs", "/ram", "ramfs", 0, NULL))
		test_perror("mount ramfs");
	if (mkdir("/ram/a", 0700) || mkdir("/ram/b", 0700) ||
	    mkdir("/ram/b/child", 0700))
		test_perror("mkdir");
	a = info("/ram/a").st_ino;
	b = info("/ram/b").st_ino;
	links = info("/ram").st_nlink;
	if (setxattr("/ram/a", "user.test", "a", 1, XATTR_CREATE))
		test_perror("setxattr");

	/* The whiteout must never hide the source on a rejected rename. */
	if (move(0) != -1 || errno != ENOTEMPTY)
		test_fail("replaced a nonempty directory");
	if (rmdir("/ram/b/child"))
		test_perror("rmdir");
	if (move(RENAME_NOREPLACE) != -1 || errno != EEXIST)
		test_fail("replaced an existing directory with NOREPLACE");
	if (info("/ram/a").st_ino != a || info("/ram/b").st_ino != b ||
	    info("/ram").st_nlink != links)
		test_fail("failed rename changed the tree");

	if (move(0))
		test_perror("renameat2");
	whiteout = info("/ram/a");
	if (!S_ISCHR(whiteout.st_mode) || whiteout.st_rdev != 0)
		test_fail("expected a whiteout at the old name");
	if (info("/ram/b").st_ino != a || info("/ram").st_nlink != links - 1)
		test_fail("wrong inode or link count after replacement");
	if (getxattr("/ram/b", "user.test", &value, 1) != 1 || value != 'a')
		test_fail("rename lost the xattr");
	if (removexattr("/ram/b", "user.test") || unlink("/ram/a") ||
	    rmdir("/ram/b") || umount("/ram"))
		test_perror("clean up ramfs");
	test_pass();
}
