#define _GNU_SOURCE

#include <errno.h>
#include <fcntl.h>
#include <linux/fs.h>
#include <linux/memfd.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <unistd.h>

/* Checks for files in memory: tmpfs CHECK PATH. */

#define PAGE 65536
#define PUNCH (FALLOC_FL_PUNCH_HOLE | FALLOC_FL_KEEP_SIZE)

#define CHECK(condition)                                                    \
	do {                                                                \
		if (!(condition)) {                                         \
			fprintf(stderr, "line %d: %s (errno: %s)\n",        \
				__LINE__, #condition, strerror(errno));     \
			exit(1);                                            \
		}                                                           \
	} while (0)
#define FAILS(call, error) CHECK((errno = 0, (call) == -1) && errno == (error))

static char in[PAGE], data[1 << 20];

static int create(const char *path, int flags)
{
	int fd = open(path, O_RDWR | O_CREAT | O_CLOEXEC | flags, 0600);

	CHECK(fd != -1);
	return fd;
}

/* O_DIRECT moves the right data, set by open() or by fcntl(). */
static void direct(const char *path)
{
	char *out;
	struct iovec parts[2];
	int fd = create(path, O_DIRECT);

	CHECK(posix_memalign((void **)&out, PAGE, PAGE) == 0);
	for (int i = 0; i < PAGE; i++)
		out[i] = i * 7 + (i >> 8);
	CHECK(pwrite(fd, out, PAGE, 0) == PAGE);
	parts[0] = (struct iovec){ out, 4096 };
	parts[1] = (struct iovec){ out + 4096, PAGE - 4096 };
	CHECK(pwritev(fd, parts, 2, PAGE) == PAGE);
	CHECK(fsync(fd) == 0);
	CHECK(pread(fd, in, PAGE, PAGE) == PAGE && memcmp(in, out, PAGE) == 0);

	fd = open(path, O_RDWR | O_CLOEXEC);
	CHECK(fd != -1);
	CHECK(pread(fd, in, PAGE, 0) == PAGE && memcmp(in, out, PAGE) == 0);
	CHECK(fcntl(fd, F_SETFL, O_DIRECT) == 0);
	memset(in, 0, PAGE);
	CHECK(pread(fd, in, PAGE, 0) == PAGE && memcmp(in, out, PAGE) == 0);
}

static void lease(const char *path)
{
	int fd;

	close(create(path, 0));
	fd = open(path, O_RDONLY | O_CLOEXEC);
	CHECK(fd != -1);
	CHECK(fcntl(fd, F_SETLEASE, F_RDLCK) == 0);
	CHECK(fcntl(fd, F_GETLEASE) == F_RDLCK);
	CHECK(fcntl(fd, F_SETLEASE, F_UNLCK) == 0);
	CHECK(fcntl(fd, F_GETLEASE) == F_UNLCK);
}

/* Holes are found, also after they were read, and can be punched. */
static void holes(const char *path)
{
	struct stat st;
	int fd = create(path, 0);

	CHECK(ftruncate(fd, 4 * PAGE) == 0);
	CHECK(pwrite(fd, data, PAGE, 2 * PAGE) == PAGE);
	CHECK(pread(fd, in, PAGE, 0) == PAGE);
	CHECK(lseek(fd, 0, SEEK_DATA) == 2 * PAGE);
	CHECK(lseek(fd, 0, SEEK_HOLE) == 0);
	CHECK(lseek(fd, 2 * PAGE, SEEK_HOLE) == 3 * PAGE);
	FAILS(lseek(fd, 3 * PAGE, SEEK_DATA), ENXIO);

	CHECK(fallocate(fd, PUNCH, 2 * PAGE + 1, 1) == 0);
	CHECK(pread(fd, in, 3, 2 * PAGE) == 3 && memcmp(in, "x\0x", 3) == 0);
	CHECK(fallocate(fd, PUNCH, 2 * PAGE, PAGE) == 0);
	FAILS(lseek(fd, 0, SEEK_DATA), ENXIO);
	CHECK(pread(fd, in, 1, 2 * PAGE) == 1 && in[0] == 0);
	CHECK(fstat(fd, &st) == 0 && st.st_size == 4 * PAGE && st.st_blocks == 0);
}

/* Neither a hole nor O_DIRECT changes the contents of a sealed memfd. */
static void seals(const char *path)
{
	static const int kinds[] = { F_SEAL_WRITE, F_SEAL_FUTURE_WRITE };

	(void)path;
	for (int i = 0; i < 2; i++) {
		char link[32];
		int direct_fd;
		int fd = syscall(SYS_memfd_create, "sealed", MFD_ALLOW_SEALING);

		CHECK(fd != -1);
		CHECK(write(fd, data, PAGE) == PAGE);
		CHECK(fcntl(fd, F_ADD_SEALS, kinds[i]) == 0);
		FAILS(fallocate(fd, PUNCH, 0, PAGE), EPERM);
		FAILS(fallocate(fd, PUNCH, 1, 1), EPERM);
		/* A memfd takes O_DIRECT only when it is opened again. */
		snprintf(link, sizeof(link), "/proc/self/fd/%d", fd);
		direct_fd = open(link, O_RDWR | O_DIRECT | O_CLOEXEC);
		CHECK(direct_fd != -1);
		FAILS(pwrite(direct_fd, "y", 1, 0), EPERM);
		CHECK(pread(fd, in, PAGE, 0) == PAGE && memcmp(in, data, PAGE) == 0);
		close(direct_fd);
		close(fd);
	}
}

static long long space(int fd)
{
	struct statfs fs;

	CHECK(fstatfs(fd, &fs) == 0);
	return (long long)fs.f_bfree * fs.f_bsize;
}

/* A hole gives its space back to a full tmpfs of 1 MiB, and no more. */
static void limit(const char *path)
{
	int fd = create(path, 0);

	CHECK(write(fd, data, sizeof(data)) == sizeof(data));
	CHECK(space(fd) == 0);
	FAILS(pwrite(fd, data, PAGE, sizeof(data)), ENOSPC);
	CHECK(fallocate(fd, PUNCH, 0, 8 * PAGE) == 0);
	CHECK(space(fd) == 8 * PAGE);
	CHECK(pwrite(fd, data, 8 * PAGE, sizeof(data)) == 8 * PAGE);
	FAILS(pwrite(fd, data, PAGE, 0), ENOSPC);
}

static void set_flags(int fd, int flags)
{
	struct statx st;
	int got;

	CHECK(ioctl(fd, FS_IOC_SETFLAGS, &flags) == 0);
	CHECK(ioctl(fd, FS_IOC_GETFLAGS, &got) == 0 && got == flags);
	CHECK(statx(fd, "", AT_EMPTY_PATH, STATX_BASIC_STATS, &st) == 0);
	CHECK(!(st.stx_attributes & STATX_ATTR_IMMUTABLE) == !(flags & FS_IMMUTABLE_FL));
	CHECK(!(st.stx_attributes & STATX_ATTR_APPEND) == !(flags & FS_APPEND_FL));
}

static void flags(const char *path)
{
	int nodump = FS_NODUMP_FL;
	int fd = create(path, 0);

	/* There is no place to keep this one. */
	FAILS(ioctl(fd, FS_IOC_SETFLAGS, &nodump), EOPNOTSUPP);
	set_flags(fd, FS_IMMUTABLE_FL);
	FAILS(unlink(path), EPERM);
	FAILS(open(path, O_WRONLY), EPERM);
	set_flags(fd, FS_APPEND_FL);
	FAILS(open(path, O_WRONLY), EPERM);
	close(open(path, O_WRONLY | O_APPEND));
	set_flags(fd, 0);
	CHECK(unlink(path) == 0);
}

int main(int argc, char **argv)
{
	static const struct {
		const char *name;
		void (*check)(const char *path);
	} checks[] = {
		{ "direct", direct }, { "lease", lease }, { "holes", holes },
		{ "seals", seals },   { "limit", limit }, { "flags", flags },
	};

	memset(data, 'x', sizeof(data));
	for (size_t i = 0; argc == 3 && i < sizeof(checks) / sizeof(*checks); i++)
		if (strcmp(argv[1], checks[i].name) == 0) {
			checks[i].check(argv[2]);
			return 0;
		}
	return 2;
}
