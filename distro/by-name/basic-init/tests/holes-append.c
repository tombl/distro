#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <sys/mount.h>
#include <sys/stat.h>

/*
 * Each round makes a new file that is a 100-byte hole, then appends 'x's to it
 * while another thread reads it. The file never shrinks, so a reader that sees
 * more than 100 bytes must see 'x' in all the rest.
 */
#define HOLE 100
#define ROUNDS 60000
static _Atomic int round_no, done_no, cur_fd;
static long bad_reads, bad_splices, grown;
static char data[60000];

static void *reader(void *arg)
{
	static char b[4096];
	int p[2];

	if (pipe(p) == -1) test_perror("pipe");
	for (int r = 1; r <= ROUNDS; r++) {
		while (atomic_load(&round_no) != r) sched_yield();
		int fd = atomic_load(&cur_fd), use_splice = r & 1;
		ssize_t n;
		do {
			if (use_splice) {
				loff_t o = 0;
				n = splice(fd, &o, p[1], NULL, 200, 0);
				if (n > 0 && read(p[0], b, sizeof(b)) != n) test_fail("short pipe read");
			} else {
				n = pread(fd, b, 200, 0);
			}
			if (n < HOLE) { printf("read returned %zd\n", n); test_fail("short read"); }
			for (int i = 0; i < HOLE; i++) if (b[i]) test_fail("hole not zero");
			for (int i = HOLE; i < n; i++)
				if (b[i] != 'x') {
					if (use_splice) bad_splices++; else bad_reads++;
					break;
				}
		} while (n == HOLE);
		grown++;
		atomic_store(&done_no, r);
	}
	return arg;
}

int main(void)
{
	pthread_t t;

	mkdir("/tmp", 0755);
	if (mount("tmpfs", "/tmp", "tmpfs", 0, NULL) == -1) test_perror("mount");
	memset(data, 'x', sizeof(data));
	pthread_create(&t, NULL, reader, NULL);
	for (int r = 1; r <= ROUNDS; r++) {
		int fd = open("/tmp/a", O_CREAT | O_EXCL | O_RDWR, 0644);
		if (fd == -1 || ftruncate(fd, HOLE) == -1) test_perror("open");
		atomic_store(&cur_fd, fd);
		atomic_store(&round_no, r);
		/* vary when the append lands in the reader's loop */
		for (volatile int i = 0; i < (r * 37) % 2000; i++) ;
		size_t len = r % 4 < 2 ? 100 : sizeof(data);
		if (pwrite(fd, data, len, HOLE) != (ssize_t)len) test_perror("pwrite");
		while (atomic_load(&done_no) != r) sched_yield();
		close(fd);
		unlink("/tmp/a");
	}
	pthread_join(t, NULL);
	printf("append race: %ld rounds, zeros instead of data: read %ld, splice %ld\n",
	       grown, bad_reads, bad_splices);
	fflush(stdout);
	if (bad_reads || bad_splices) test_fail("reader saw zeros for appended data");
	test_pass();
}
