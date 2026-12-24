#define _GNU_SOURCE
#include "test.h"

#include <dirent.h>
#include <fcntl.h>
#include <stdlib.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/xattr.h>
#include <unistd.h>

/*
 * An overlay renames a directory that exists in its lower layer by moving
 * only the copied-up directory and recording where it came from in a
 * trusted.overlay.redirect xattr, which needs redirect_dir=on: the arch
 * default. Without it rename(2) fails with EXDEV and mv(1) silently copies
 * the whole tree instead. Both layers are ramfs, like the image overlays'
 * upper.
 */

#define LOWER "/scratch/lower"
#define RW "/scratch/rw"
#define UPPER RW "/upper"
#define MERGED "/scratch/merged"
#define OPTIONS "lowerdir=" LOWER ",upperdir=" UPPER ",workdir=" RW "/work"

static void make_directory(const char *path)
{
	if (mkdir(path, 0755) == -1 && errno != EEXIST)
		test_perror(path);
}

static void write_file(const char *path, const char *contents)
{
	int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
	size_t length = strlen(contents);

	if (fd == -1)
		test_perror(path);
	if (write(fd, contents, length) != (ssize_t)length)
		test_perror(path);
	if (close(fd) == -1)
		test_perror(path);
}

static void expect_contents(const char *path, const char *contents)
{
	char buffer[64];
	char message[256];
	ssize_t length;
	int fd = open(path, O_RDONLY | O_CLOEXEC);

	if (fd == -1)
		test_perror(path);
	length = read(fd, buffer, sizeof(buffer) - 1);
	if (length == -1)
		test_perror(path);
	close(fd);
	buffer[length] = '\0';
	if (strcmp(buffer, contents) != 0) {
		snprintf(message, sizeof(message), "%s read \"%s\", not \"%s\"",
			 path, buffer, contents);
		test_fail(message);
	}
}

static void expect_missing(const char *path)
{
	char message[256];
	struct stat st;

	if (lstat(path, &st) == 0) {
		snprintf(message, sizeof(message), "%s still exists", path);
		test_fail(message);
	}
	if (errno != ENOENT)
		test_perror(path);
}

/* Fails with the reason if the overlay can't rename it in place. */
static void move(const char *from, const char *to)
{
	char message[256];

	if (rename(from, to) == 0)
		return;
	snprintf(message, sizeof(message), "rename %s to %s: %s%s", from, to,
		 strerror(errno),
		 errno == EXDEV ? " (mv would copy instead of renaming)" : "");
	test_fail(message);
}

/*
 * The entries of a directory other than . and .., sorted and joined by
 * spaces. A whiteout is a character device, listed as "!name".
 */
static int compare(const void *a, const void *b)
{
	return strcmp(*(char *const *)a, *(char *const *)b);
}

static void expect_entries(const char *path, const char *expected)
{
	char *names[16];
	char listing[256] = "";
	char message[512];
	struct dirent *entry;
	size_t count = 0, used = 0;
	DIR *directory = opendir(path);

	if (!directory)
		test_perror(path);
	while ((errno = 0, entry = readdir(directory))) {
		if (!strcmp(entry->d_name, ".") || !strcmp(entry->d_name, ".."))
			continue;
		if (count == sizeof(names) / sizeof(*names))
			test_fail("too many directory entries");
		if (asprintf(&names[count++], "%s%s",
			     entry->d_type == DT_CHR ? "!" : "",
			     entry->d_name) == -1)
			test_perror("asprintf");
	}
	if (errno)
		test_perror(path);
	closedir(directory);

	qsort(names, count, sizeof(*names), compare);
	for (size_t i = 0; i < count; i++) {
		int n = snprintf(listing + used, sizeof(listing) - used, "%s%s",
				 i ? " " : "", names[i]);
		if (n < 0 || (size_t)n >= sizeof(listing) - used)
			test_fail("directory listing too long");
		used += n;
		free(names[i]);
	}
	if (strcmp(listing, expected) != 0) {
		snprintf(message, sizeof(message),
			 "%s lists \"%s\", not \"%s\"", path, listing, expected);
		test_fail(message);
	}
}

static ino_t inode_of(const char *path)
{
	struct stat st;

	if (stat(path, &st) == -1)
		test_perror(path);
	return st.st_ino;
}

/* The upper directory records the lower one it was renamed from. */
static void expect_redirect(const char *upper, const char *lower)
{
	char buffer[256];
	char message[512];
	ssize_t length;

	length = getxattr(upper, "trusted.overlay.redirect", buffer,
			  sizeof(buffer) - 1);
	if (length == -1)
		test_perror("getxattr trusted.overlay.redirect");
	buffer[length] = '\0';
	if (strcmp(buffer, lower) != 0) {
		snprintf(message, sizeof(message),
			 "%s redirects to \"%s\", not \"%s\"", upper, buffer,
			 lower);
		test_fail(message);
	}
}

static void mount_overlay(void)
{
	if (mount("overlay", MERGED, "overlay", 0, OPTIONS) == -1)
		test_perror("mount overlay");
}

int main(void)
{
	ino_t inode;

	make_directory("/scratch");
	if (mount("scratch", "/scratch", "tmpfs", 0, "mode=0755") == -1)
		test_perror("mount /scratch");
	make_directory(LOWER);
	make_directory(RW);
	make_directory(MERGED);

	/* A populated read-only lower layer, standing in for an image. */
	if (mount("lower", LOWER, "tmpfs", 0, "mode=0755") == -1)
		test_perror("mount lower");
	make_directory(LOWER "/tree");
	make_directory(LOWER "/tree/sub");
	write_file(LOWER "/tree/a", "a");
	write_file(LOWER "/tree/sub/b", "b");
	make_directory(LOWER "/merged");
	write_file(LOWER "/merged/lower", "lower");
	write_file(LOWER "/file", "file");
	if (mount(NULL, LOWER, NULL, MS_REMOUNT | MS_RDONLY, NULL) == -1)
		test_perror("remount lower read-only");

	if (mount("rw", RW, "tmpfs", 0, "mode=0755") == -1)
		test_perror("mount rw");
	make_directory(UPPER);
	make_directory(RW "/work");
	mount_overlay();

	/* A directory only in the upper layer is an ordinary rename. */
	make_directory(MERGED "/new");
	write_file(MERGED "/new/c", "c");
	inode = inode_of(MERGED "/new");
	move(MERGED "/new", MERGED "/fresh");
	expect_missing(MERGED "/new");
	expect_contents(MERGED "/fresh/c", "c");
	if (inode_of(MERGED "/fresh") != inode)
		test_fail("renaming an upper directory changed its inode");

	/* A file from the lower layer is copied up and its old name whited out. */
	move(MERGED "/file", MERGED "/renamed");
	expect_missing(MERGED "/file");
	expect_contents(MERGED "/renamed", "file");

	/* A populated lower directory moves without copying its children. */
	move(MERGED "/tree", MERGED "/moved");
	expect_missing(MERGED "/tree");
	expect_contents(MERGED "/moved/a", "a");
	expect_contents(MERGED "/moved/sub/b", "b");
	expect_entries(MERGED "/moved", "a sub");
	expect_entries(UPPER "/moved", "");
	expect_redirect(UPPER "/moved", "tree");

	/* And again, into another directory, with an absolute redirect. */
	move(MERGED "/moved", MERGED "/fresh/deeper");
	expect_missing(MERGED "/moved");
	expect_contents(MERGED "/fresh/deeper/sub/b", "b");
	expect_redirect(UPPER "/fresh/deeper", "/tree");

	/* A file can leave a renamed lower directory, and come back. */
	move(MERGED "/fresh/deeper/a", MERGED "/a");
	expect_entries(MERGED "/fresh/deeper", "sub");
	move(MERGED "/a", MERGED "/fresh/deeper/a");

	/* A merged directory keeps both layers' entries. */
	write_file(MERGED "/merged/upper", "upper");
	move(MERGED "/merged", MERGED "/both");
	expect_missing(MERGED "/merged");
	expect_entries(MERGED "/both", "lower upper");
	expect_contents(MERGED "/both/lower", "lower");
	expect_contents(MERGED "/both/upper", "upper");

	/* The old names are whiteouts, so are hidden from the merged root. */
	expect_entries(MERGED, "both fresh renamed");
	expect_entries(UPPER, "!file !merged !tree both fresh renamed");

	/* The upper layer alone reproduces the renames when mounted again. */
	if (umount(MERGED) == -1)
		test_perror("umount overlay");
	mount_overlay();
	expect_entries(MERGED, "both fresh renamed");
	expect_entries(MERGED "/fresh/deeper", "a sub");
	expect_contents(MERGED "/fresh/deeper/a", "a");
	expect_contents(MERGED "/fresh/deeper/sub/b", "b");
	expect_entries(MERGED "/both", "lower upper");
	expect_contents(MERGED "/renamed", "file");

	if (umount(MERGED) == -1)
		test_perror("umount overlay");
	if (umount(RW) == -1)
		test_perror("umount rw");
	if (umount(LOWER) == -1)
		test_perror("umount lower");
	if (umount("/scratch") == -1)
		test_perror("umount /scratch");
	test_pass();
}
