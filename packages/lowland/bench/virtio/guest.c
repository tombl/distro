// SPDX-License-Identifier: MIT
//
// The guest half of guest.ts. Each command loads one device for a while and
// prints one JSON line of what it saw.

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/fs.h>
#include <linux/vm_sockets.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

#define MAX_SAMPLES 200000
#define MAX_THREADS 64
#define DROP_BEHIND (8 << 20)

static void die(const char *what) {
	fprintf(stderr, "%s: %s\n", what, strerror(errno));
	exit(1);
}

static uint64_t now(void) {
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return ts.tv_sec * 1000000000ull + ts.tv_nsec;
}

struct samples {
	uint64_t ops, bytes, count;
	uint32_t *ns;
};

static void samples_init(struct samples *s) {
	memset(s, 0, sizeof *s);
	s->ns = malloc(MAX_SAMPLES * sizeof *s->ns);
	if (!s->ns) die("malloc");
}

static void sample(struct samples *s, uint64_t ns, uint64_t bytes) {
	s->ops++;
	s->bytes += bytes;
	if (s->count < MAX_SAMPLES) s->ns[s->count++] = ns > UINT32_MAX ? UINT32_MAX : ns;
}

static int compare(const void *a, const void *b) {
	uint32_t x = *(const uint32_t *)a, y = *(const uint32_t *)b;
	return (x > y) - (x < y);
}

static void report(struct samples *s, uint64_t ns) {
	qsort(s->ns, s->count, sizeof *s->ns, compare);
	uint32_t p50 = s->count ? s->ns[s->count / 2] : 0;
	uint32_t p99 = s->count ? s->ns[s->count * 99 / 100] : 0;
	printf("{\"ops\":%llu,\"bytes\":%llu,\"ns\":%llu,\"p50\":%u,\"p99\":%u}\n",
	       (unsigned long long)s->ops, (unsigned long long)s->bytes,
	       (unsigned long long)ns, p50, p99);
}

static void *aligned(size_t length) {
	void *p;
	if (posix_memalign(&p, 65536, length < 65536 ? 65536 : length)) die("posix_memalign");
	memset(p, 0x5a, length);
	return p;
}

/* syscall MS: what entering the kernel and reading the clock cost by themselves */
static void bench_syscall(uint64_t ms) {
	struct samples s;
	samples_init(&s);
	uint64_t start = now(), end = start + ms * 1000000, t = start;
	while (t < end) {
		getppid();
		uint64_t next = now();
		sample(&s, next - t, 0);
		t = next;
	}
	report(&s, t - start);
}

static int ping[2], pong[2];

static void *ponger(void *arg) {
	char c;
	while (read(ping[0], &c, 1) == 1)
		if (write(pong[1], &c, 1) != 1) break;
	return arg;
}

/* wake MS: sleep and wake between two threads, with no device involved */
static void bench_wake(uint64_t ms) {
	struct samples s;
	pthread_t thread;
	char c = 0;
	samples_init(&s);
	if (pipe(ping) || pipe(pong)) die("pipe");
	if (pthread_create(&thread, NULL, ponger, NULL)) die("pthread_create");
	uint64_t start = now(), end = start + ms * 1000000, t = start;
	while (t < end) {
		if (write(ping[1], &c, 1) != 1 || read(pong[0], &c, 1) != 1) die("pipe");
		uint64_t next = now();
		sample(&s, next - t, 0);
		t = next;
	}
	report(&s, t - start);
	exit(0);
}

static pthread_barrier_t block_ready;

struct block_job {
	pthread_t thread;
	int fd, write, readahead, index, threads;
	size_t length;
	uint64_t size, duration, start, finish;
	struct samples samples;
};

/*
 * User memory is not kernel memory here, so O_DIRECT fails with EFAULT and
 * every request goes through the page cache. Dropping what was used keeps the
 * device busy. The kernel drops only whole folios, and a page is 64 KiB, so a
 * smaller read would mostly hit the cache.
 */
static void *block_thread(void *arg) {
	struct block_job *job = arg;
	char *buffer = aligned(job->length);
	uint64_t blocks = job->size / job->length;
	uint64_t first = blocks / job->threads * job->index, i = 0;
	/* Starting the workers can take longer than the whole sample. */
	pthread_barrier_wait(&block_ready);
	job->start = now();
	uint64_t t = job->start;
	while (t - job->start < job->duration) {
		/* A stride defeats readahead's guesses, and the page allocator's. */
		uint64_t block = first + (job->readahead ? i : i * 7) % (blocks / job->threads);
		off_t offset = (off_t)block * job->length;
		ssize_t n;
		i++;
		if (job->write) {
			n = pwrite(job->fd, buffer, job->length, offset);
			if (sync_file_range(job->fd, offset, job->length,
					    SYNC_FILE_RANGE_WAIT_BEFORE | SYNC_FILE_RANGE_WRITE |
						    SYNC_FILE_RANGE_WAIT_AFTER))
				die("sync_file_range");
		} else {
			n = pread(job->fd, buffer, job->length, offset);
		}
		if (n != (ssize_t)job->length) die("block I/O");
		if (!job->readahead)
			posix_fadvise(job->fd, offset, job->length, POSIX_FADV_DONTNEED);
		else if ((offset + n) % DROP_BEHIND == 0)
			/* Readahead's folios are large, and what is ahead must stay. */
			posix_fadvise(job->fd, offset + n - DROP_BEHIND, DROP_BEHIND,
				      POSIX_FADV_DONTNEED);
		uint64_t next = now();
		sample(&job->samples, next - t, n);
		t = next;
	}
	job->finish = t;
	return NULL;
}

/* block DEVICE read|write random|sequential LENGTH THREADS MS */
static void bench_block(char **argv) {
	static struct block_job jobs[MAX_THREADS];
	int write = !strcmp(argv[1], "write");
	int readahead = !strcmp(argv[2], "sequential");
	int threads = atoi(argv[4]);
	int fd = open(argv[0], write ? O_RDWR : O_RDONLY);
	uint64_t size;
	if (fd < 0) die(argv[0]);
	if (threads < 1 || threads > MAX_THREADS) {
		fprintf(stderr, "too many threads\n");
		exit(2);
	}
	if (ioctl(fd, BLKGETSIZE64, &size)) die("BLKGETSIZE64");
	posix_fadvise(fd, 0, 0, POSIX_FADV_DONTNEED);
	if (!readahead) posix_fadvise(fd, 0, 0, POSIX_FADV_RANDOM);
	uint64_t duration = strtoull(argv[5], NULL, 10) * 1000000;
	if (pthread_barrier_init(&block_ready, NULL, threads)) die("pthread_barrier_init");
	for (int i = 0; i < threads; i++) {
		jobs[i] = (struct block_job){ .fd = fd, .write = write, .readahead = readahead,
			.index = i, .threads = threads, .length = strtoul(argv[3], NULL, 10),
			.size = size, .duration = duration };
		samples_init(&jobs[i].samples);
		if (pthread_create(&jobs[i].thread, NULL, block_thread, &jobs[i]))
			die("pthread_create");
	}
	struct samples all = { 0 };
	all.ns = malloc((size_t)threads * MAX_SAMPLES * sizeof *all.ns);
	if (!all.ns) die("malloc");
	uint64_t start = UINT64_MAX, finish = 0;
	for (int i = 0; i < threads; i++) {
		struct samples *s = &jobs[i].samples;
		pthread_join(jobs[i].thread, NULL);
		if (jobs[i].start < start) start = jobs[i].start;
		if (jobs[i].finish > finish) finish = jobs[i].finish;
		memcpy(all.ns + all.count, s->ns, s->count * sizeof *s->ns);
		all.count += s->count;
		all.ops += s->ops;
		all.bytes += s->bytes;
	}
	report(&all, finish - start);
}

/* flush DEVICE MS: write one page and make it durable */
static void bench_flush(char **argv) {
	struct samples s;
	samples_init(&s);
	int fd = open(argv[0], O_RDWR);
	if (fd < 0) die(argv[0]);
	char *buffer = aligned(4096);
	uint64_t start = now(), end = start + strtoull(argv[1], NULL, 10) * 1000000, t = start;
	while (t < end) {
		if (pwrite(fd, buffer, 4096, 0) != 4096 || fsync(fd)) die("flush");
		uint64_t next = now();
		sample(&s, next - t, 4096);
		t = next;
	}
	report(&s, t - start);
}

static void raw_mode(int fd) {
	struct termios t;
	if (tcgetattr(fd, &t)) return;
	cfmakeraw(&t);
	if (tcsetattr(fd, TCSANOW, &t)) die("tcsetattr");
}

/* read|write FILE LENGTH MS: a character device */
static void bench_char(char **argv, int writing) {
	struct samples s;
	samples_init(&s);
	size_t length = strtoul(argv[1], NULL, 10);
	int fd = open(argv[0], (writing ? O_WRONLY : O_RDONLY) | O_NOCTTY);
	if (fd < 0) die(argv[0]);
	raw_mode(fd);
	char *buffer = aligned(length);
	uint64_t start = now(), end = start + strtoull(argv[2], NULL, 10) * 1000000, t = start;
	while (t < end) {
		ssize_t n = writing ? write(fd, buffer, length) : read(fd, buffer, length);
		if (n <= 0) die("character device");
		uint64_t next = now();
		sample(&s, next - t, n);
		t = next;
	}
	if (writing) tcdrain(fd);
	report(&s, now() - start);
}

/* drain FILE TOTAL: read what the host sends, timed from the first byte */
static void bench_drain(char **argv) {
	struct samples s;
	samples_init(&s);
	uint64_t total = strtoull(argv[1], NULL, 10);
	int fd = open(argv[0], O_RDWR | O_NOCTTY);
	if (fd < 0) die(argv[0]);
	raw_mode(fd);
	char *buffer = aligned(65536);
	/* Tells the host that the terminal is raw. */
	if (write(fd, "!", 1) != 1) die("write");
	if (read(fd, buffer, 1) != 1) die("read");
	uint64_t start = now(), t = start;
	while (s.bytes < total) {
		ssize_t n = read(fd, buffer, 65536);
		if (n <= 0) die("drain");
		uint64_t next = now();
		sample(&s, next - t, n);
		t = next;
	}
	report(&s, t - start);
}

static int dial(const char *kind, const char *host, int port) {
	int fd, one = 1;
	if (!strcmp(kind, "vsock")) {
		struct sockaddr_vm address = { .svm_family = AF_VSOCK,
			.svm_cid = VMADDR_CID_HOST, .svm_port = port };
		fd = socket(AF_VSOCK, SOCK_STREAM, 0);
		if (fd < 0 || connect(fd, (void *)&address, sizeof address)) die("vsock");
		return fd;
	}
	struct sockaddr_in address = { .sin_family = AF_INET, .sin_port = htons(port) };
	inet_pton(AF_INET, host, &address.sin_addr);
	int udp = !strcmp(kind, "udp");
	fd = socket(AF_INET, udp ? SOCK_DGRAM : SOCK_STREAM, 0);
	if (fd < 0 || connect(fd, (void *)&address, sizeof address)) die(kind);
	if (!udp) setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
	return fd;
}

/* send|receive|ping KIND HOST PORT LENGTH MS */
static void bench_socket(const char *mode, char **argv) {
	struct samples s;
	samples_init(&s);
	int udp = !strcmp(argv[0], "udp");
	int fd = dial(argv[0], argv[1], atoi(argv[2]));
	size_t length = strtoul(argv[3], NULL, 10);
	char *buffer = aligned(length < 65536 ? 65536 : length);
	uint64_t ms = strtoull(argv[4], NULL, 10);

	if (!strcmp(mode, "receive")) {
		/* The host streams until its time is up, then closes or goes quiet. */
		struct timeval quiet = { .tv_usec = 300000 };
		uint32_t request[2] = { length, ms };
		if (udp) setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &quiet, sizeof quiet);
		if (write(fd, request, sizeof request) != sizeof request) die("request");
		uint64_t start = 0, t = 0;
		for (;;) {
			ssize_t n = read(fd, buffer, udp ? 65536 : length);
			if (n <= 0) break;
			uint64_t next = now();
			if (start) sample(&s, next - t, n);
			else start = next;
			t = next;
		}
		report(&s, t - start);
		return;
	}

	int echo = !strcmp(mode, "ping");
	uint64_t start = now(), end = start + ms * 1000000, t = start;
	while (t < end) {
		ssize_t n = write(fd, buffer, length);
		if (n < 0 && errno == ENOBUFS) continue;
		if (n <= 0) die("send");
		for (size_t got = 0; echo && got < length;) {
			ssize_t r = read(fd, buffer, length - got);
			if (r <= 0) die("echo");
			got += r;
		}
		uint64_t next = now();
		sample(&s, next - t, n);
		t = next;
	}
	if (!echo && !udp) {
		/* Count the time until the host has everything. */
		shutdown(fd, SHUT_WR);
		while (read(fd, buffer, 65536) > 0);
	}
	report(&s, now() - start);
}

int main(int argc, char **argv) {
	const char *mode = argc > 1 ? argv[1] : "";
	if (argc == 3 && !strcmp(mode, "syscall")) bench_syscall(strtoull(argv[2], NULL, 10));
	else if (argc == 3 && !strcmp(mode, "wake")) bench_wake(strtoull(argv[2], NULL, 10));
	else if (argc == 8 && !strcmp(mode, "block")) bench_block(argv + 2);
	else if (argc == 4 && !strcmp(mode, "flush")) bench_flush(argv + 2);
	else if (argc == 5 && !strcmp(mode, "read")) bench_char(argv + 2, 0);
	else if (argc == 5 && !strcmp(mode, "write")) bench_char(argv + 2, 1);
	else if (argc == 4 && !strcmp(mode, "drain")) bench_drain(argv + 2);
	else if (argc == 7) bench_socket(mode, argv + 2);
	else {
		fprintf(stderr, "unknown command\n");
		return 2;
	}
	return 0;
}
