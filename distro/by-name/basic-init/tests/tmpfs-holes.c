#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <pthread.h>
#include <sys/mount.h>
#include <sys/sendfile.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/sysinfo.h>
#include <time.h>

/* Reading a hole in a file on tmpfs returns zeros and allocates nothing. */
#define MB (1 << 20)
static char buf[MB], want[MB];
static int bad;
#define CHECK(c, ...) do { if (!(c)) { printf("BAD: " __VA_ARGS__); printf("\n"); bad = 1; } } while (0)

static long blocks(int fd)
{
	struct stat st;
	if (fstat(fd, &st) == -1) test_perror("fstat");
	return st.st_blocks;
}
static long free_mb(void)
{
	struct sysinfo i;
	sysinfo(&i);
	return (long)((unsigned long long)i.freeram * i.mem_unit / MB);
}
static double now(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1e9 + t.tv_nsec;
}

static volatile int stop, torn;
static int rfd;
static void *reader(void *arg)
{
	static char b[256 * 1024];
	while (!stop) {
		ssize_t n = pread(rfd, b, sizeof(b), 0);
		for (ssize_t i = 0; i < n; i++)
			if (b[i] != 0 && b[i] != 'w') { torn = 1; return 0; }
	}
	return arg;
}

int main(void)
{
	mkdir("/tmp", 0755);
	if (mount("tmpfs", "/tmp", "tmpfs", 0, NULL) == -1) test_perror("mount");
	int fd = open("/tmp/f", O_CREAT | O_RDWR, 0644), p[2];
	long before = free_mb();
	ssize_t n; size_t total = 0;

	/* 1: read() over a hole */
	ftruncate(fd, 256 * MB);
	while ((n = read(fd, buf, sizeof(buf))) > 0) {
		total += n;
		for (ssize_t i = 0; i < n; i++) if (buf[i]) test_fail("hole not zero");
	}
	CHECK(total == 256u * MB, "read %zu", total);
	CHECK(blocks(fd) == 0, "read() left %ld blocks", blocks(fd));
	printf("read 256 MB hole: blocks %ld, free %ld -> %ld MB\n", blocks(fd), before, free_mb());

	/* with linux#160: a hole read does not count towards the size limit */
	struct statvfs v0, v1;
	mkdir("/tmp/s", 0755);
	if (mount("tmpfs", "/tmp/s", "tmpfs", 0, "size=3m") == -1) test_perror("mount");
	int sm = open("/tmp/s/f", O_CREAT | O_RDWR, 0644);
	ftruncate(sm, 64 * MB);
	statvfs("/tmp/s", &v0);
	while (read(sm, buf, sizeof(buf)) > 0) ;
	statvfs("/tmp/s", &v1);
	printf("3 MB tmpfs, 64 MB hole read: free blocks %lu -> %lu of %lu\n",
	       (long)v0.f_bavail, (long)v1.f_bavail, (long)v1.f_blocks);
	CHECK(v0.f_bavail == v1.f_bavail, "hole read used the limit");

	/* 2: sendfile() over a hole, into a file */
	int out = open("/tmp/out", O_CREAT | O_RDWR, 0644);
	off_t off = 0;
	int g = open("/tmp/g", O_CREAT | O_RDWR, 0644);
	ftruncate(g, 4 * MB + 5);
	total = 0;
	while ((n = sendfile(out, g, &off, 1 << 30)) > 0) total += n;
	CHECK(n == 0 && total == 4 * MB + 5, "sendfile %zu n %zd %s", total, n, strerror(errno));
	CHECK(blocks(g) == 0, "sendfile() left %ld blocks", blocks(g));

	/* 3: data and holes mixed; every way of reading agrees */
	int m = open("/tmp/m", O_CREAT | O_RDWR, 0644);
	size_t len = 700001;
	ftruncate(m, len);
	size_t at[] = { 3, 65530, 200000, 262144, 700000 }, l[] = { 10, 12, 1, 65536, 1 };
	for (int i = 0; i < 5; i++) {
		memset(want + at[i], 'a' + i, l[i]);
		if (pwrite(m, want + at[i], l[i], at[i]) != (ssize_t)l[i]) test_perror("pwrite");
	}
	long b0 = blocks(m);
	size_t step[] = { 1u << 20, 65536, 4096, 12345, 777 };
	for (int s = 0; s < 5; s++) {
		size_t o = 0;
		memset(buf, 'x', sizeof(buf));
		while ((n = pread(m, buf + o, step[s] < MB - o ? step[s] : MB - o, o)) > 0) o += n;
		CHECK(o == len && !memcmp(buf, want, len), "pread step %zu", step[s]);
	}
	if (pipe(p) == -1) test_perror("pipe");
	for (int s = 0; s < 5; s++) {
		size_t o = 0; loff_t so = 0;
		memset(buf, 'x', sizeof(buf));
		while ((n = splice(m, &so, p[1], NULL, step[s], 0)) > 0)
			while (n > 0) {
				ssize_t r = read(p[0], buf + o, n);
				if (r <= 0) test_perror("pipe read");
				o += r; n -= r;
			}
		CHECK(o == len && !memcmp(buf, want, len), "splice step %zu: %zu", step[s], o);
	}
	CHECK(blocks(m) == b0, "blocks %ld -> %ld", b0, blocks(m));
	CHECK(pread(m, buf, 10, len) == 0 && pread(m, buf, 10, 1u << 30) == 0, "read past the end");
	CHECK(pread(m, buf, 10, len - 4) == 4, "short read at the end");
	CHECK(pread(fd, (void *)0xfff00000u, 4096, 0) == -1 && errno == EFAULT, "bad address: %s", strerror(errno));

	/* 4: a hole becoming data while another thread reads it */
	pthread_t t;
	rfd = open("/tmp/r", O_CREAT | O_RDWR, 0644);
	memset(buf, 'w', sizeof(buf));
	pthread_create(&t, NULL, reader, NULL);
	for (int i = 0; i < 3000; i++) {
		ftruncate(rfd, 0); ftruncate(rfd, 256 * 1024);
		pwrite(rfd, buf, 100000, 50000);
	}
	stop = 1; pthread_join(t, NULL);
	CHECK(!torn, "reader saw other bytes");

	/* speed of data reads, which take the new path too */
	int d = open("/tmp/d", O_CREAT | O_RDWR, 0644);
	for (int i = 0; i < 16; i++) write(d, buf, MB);
	size_t sz[] = { 64, 4096, 65536, MB };
	for (int s = 0; s < 4; s++) {
		double best = 1e18;
		int reps = sz[s] >= 65536 ? 300 : 20000;
		for (int r = 0; r < 9; r++) {
			double a = now();
			for (int i = 0; i < reps; i++) pread(d, buf, sz[s], (off_t)(i % 16) * MB);
			a = (now() - a) / reps; if (a < best) best = a;
		}
		printf("pread %zu: %.0f ns\n", sz[s], best);
	}
	double best = 1e18;
	for (int r = 0; r < 9; r++) {
		double a = now(); off = 0;
		int nul = open("/tmp/out", O_RDWR | O_TRUNC);
		while (sendfile(nul, d, &off, 1 << 30) > 0) ;
		a = now() - a; if (a < best) best = a; close(nul);
	}
	printf("sendfile 16 MB: %.2f ms\n", best / 1e6);
	fflush(stdout);
	if (bad) test_fail("see above");
	test_pass();
}
