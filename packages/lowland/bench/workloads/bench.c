// The guest and native half of the workload benchmark, one static program.
//
//   bench time NAME COMMAND...   runs a command, and prints when it started and
//                                ended on the wall clock, and its status
//   bench serve PORT DIRECTORY   an HTTP/1.1 file server, one connection at a
//                                time, which echoes WebSocket messages
//   bench micro                  microbenchmarks of the kernel's basic parts
//   bench clock                  prints the wall clock
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/mount.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;

static void die(const char *what)
{
	perror(what);
	exit(1);
}

static long long now(clockid_t clock)
{
	struct timespec t;

	clock_gettime(clock, &t);
	return t.tv_sec * 1000000000LL + t.tv_nsec;
}

static int run(char **argv)
{
	pid_t pid;
	int status;

	errno = posix_spawnp(&pid, argv[0], NULL, NULL, argv, environ);
	if (errno)
		die(argv[0]);
	if (waitpid(pid, &status, 0) != pid)
		die("waitpid");
	return status;
}

/* Processes started since boot. */
static long forks(void)
{
	char line[256];
	long count = 0;
	FILE *file = fopen("/proc/stat", "r");

	while (file && fgets(line, sizeof(line), file))
		if (sscanf(line, "processes %ld", &count) == 1)
			break;
	if (file)
		fclose(file);
	return count;
}

static int time_command(int argc, char **argv)
{
	long before = forks();
	long long wall = now(CLOCK_REALTIME), start = now(CLOCK_MONOTONIC);
	int status = run(argv + 1);
	long long took = now(CLOCK_MONOTONIC) - start;

	(void)argc;
	printf("@@ %s %lld %lld %d %ld\n", argv[0], wall, took, status, forks() - before);
	return status ? 1 : 0;
}

/* SHA-1, only for the WebSocket handshake. */
static void sha1(const uint8_t *data, size_t length, uint8_t digest[20])
{
	uint32_t h[5] = { 0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0 };
	uint8_t block[256] = { 0 };
	size_t total = (length + 9 + 63) / 64 * 64;

	memcpy(block, data, length);
	block[length] = 0x80;
	for (int i = 0; i < 8; i++)
		block[total - 1 - i] = (uint64_t)length * 8 >> (8 * i);
#define ROL(x, n) ((x) << (n) | (x) >> (32 - (n)))
	for (size_t at = 0; at < total; at += 64) {
		uint32_t w[80], a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];

		for (int i = 0; i < 16; i++)
			w[i] = (uint32_t)block[at + 4 * i] << 24 | block[at + 4 * i + 1] << 16 |
			       block[at + 4 * i + 2] << 8 | block[at + 4 * i + 3];
		for (int i = 16; i < 80; i++)
			w[i] = ROL(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
		for (int i = 0; i < 80; i++) {
			uint32_t f = i < 20 ? (b & c) | (~b & d) :
				     i < 40 ? b ^ c ^ d :
				     i < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
			uint32_t k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 :
				     i < 60 ? 0x8f1bbcdc : 0xca62c1d6;
			uint32_t next = ROL(a, 5) + f + e + k + w[i];

			e = d, d = c, c = ROL(b, 30), b = a, a = next;
		}
		h[0] += a, h[1] += b, h[2] += c, h[3] += d, h[4] += e;
	}
	for (int i = 0; i < 20; i++)
		digest[i] = h[i / 4] >> (24 - i % 4 * 8);
}

static void send_all(int fd, const void *data, size_t length)
{
	while (length) {
		ssize_t sent = write(fd, data, length);

		if (sent <= 0)
			return;
		data = (const char *)data + sent;
		length -= sent;
	}
}

static int read_all(int fd, void *data, size_t length)
{
	while (length) {
		ssize_t got = read(fd, data, length);

		if (got <= 0)
			return -1;
		data = (char *)data + got;
		length -= got;
	}
	return 0;
}

static void echo_messages(int fd, const char *key)
{
	static const char digits[] =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	static uint8_t message[1 << 20];
	char text[256], accept[29];
	uint8_t digest[21] = { 0 };
	int length = snprintf(text, sizeof(text), "%.24s258EAFA5-E914-47DA-95CA-C5AB0DC85B11", key);

	sha1((uint8_t *)text, length, digest);
	for (int i = 0; i < 7; i++) {
		uint32_t bits = digest[3 * i] << 16 | digest[3 * i + 1] << 8 | digest[3 * i + 2];

		for (int j = 0; j < 4; j++)
			accept[4 * i + j] = digits[bits >> (18 - 6 * j) & 63];
	}
	accept[27] = '=';
	accept[28] = 0;
	length = snprintf(text, sizeof(text),
			  "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
			  "Connection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", accept);
	send_all(fd, text, length);
	for (;;) {
		uint8_t head[14];
		size_t size, header = 2;

		if (read_all(fd, head, 2))
			return;
		size = head[1] & 127;
		if (size == 126) {
			if (read_all(fd, head + 2, 2))
				return;
			size = head[2] << 8 | head[3];
			header = 4;
		} else if (size == 127) {
			if (read_all(fd, head + 2, 8))
				return;
			size = (size_t)head[6] << 24 | head[7] << 16 | head[8] << 8 | head[9];
			header = 10;
		}
		if (size > sizeof(message) - 14 || read_all(fd, head + 10, 4) ||
		    read_all(fd, message + header, size))
			return;
		for (size_t i = 0; i < size; i++)
			message[header + i] ^= head[10 + i % 4];
		head[1] &= 127;
		memcpy(message, head, header);
		send_all(fd, message, header + size);
		if ((head[0] & 15) == 8)
			return;
	}
}

static void answer(int fd, const char *directory)
{
	static char buffer[1 << 16];
	char path[512], *key;
	size_t used = 0;
	struct stat info;
	ssize_t got;
	int file;

	do {
		got = read(fd, buffer + used, sizeof(buffer) - 1 - used);
		if (got <= 0)
			return;
		used += got;
		buffer[used] = 0;
	} while (!strstr(buffer, "\r\n\r\n"));
	key = strcasestr(buffer, "sec-websocket-key:");
	if (key) {
		key += strlen("sec-websocket-key:");
		echo_messages(fd, key + strspn(key, " "));
		return;
	}
	snprintf(path, sizeof(path), "%s/%.*s", directory,
		 (int)strcspn(buffer + 5, " ?"), buffer + 5);
	file = open(path, O_RDONLY);
	if (file < 0 || fstat(file, &info)) {
		send_all(fd, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", 66);
		return;
	}
	got = snprintf(buffer, sizeof(buffer),
		       "HTTP/1.1 200 OK\r\nContent-Length: %lld\r\nConnection: close\r\n"
		       "Access-Control-Allow-Origin: *\r\n"
		       "Cross-Origin-Resource-Policy: cross-origin\r\n\r\n",
		       (long long)info.st_size);
	send_all(fd, buffer, got);
	while ((got = read(file, buffer, sizeof(buffer))) > 0)
		send_all(fd, buffer, got);
	close(file);
}

static int serve(int port, const char *directory)
{
	struct sockaddr_in address = { .sin_family = AF_INET, .sin_port = htons(port) };
	int one = 1, listener = socket(AF_INET, SOCK_STREAM, 0);

	signal(SIGPIPE, SIG_IGN);
	setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
	if (bind(listener, (struct sockaddr *)&address, sizeof(address)) || listen(listener, 16))
		die("listen");
	puts("serving");
	fflush(stdout);
	for (;;) {
		int fd = accept(listener, NULL, NULL);

		if (fd < 0)
			die("accept");
		setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
		answer(fd, directory);
		shutdown(fd, SHUT_WR);
		close(fd);
	}
}

/* Each prints the best of five rounds: the cost without the machine's noise. */
#define MICRO(name, unit, count, body)                                        \
	do {                                                                  \
		double best = 1e30;                                           \
		for (int round = 0; round < 5; round++) {                     \
			long long start = now(CLOCK_MONOTONIC);               \
			for (long i = 0; i < (count); i++) {                  \
				body;                                         \
			}                                                     \
			double each = (double)(now(CLOCK_MONOTONIC) - start) / (count); \
			if (each < best)                                      \
				best = each;                                  \
		}                                                             \
		printf("micro %s %.3f %s\n", name, best / (unit), (unit) == 1 ? "ns" : "us"); \
		fflush(stdout);                                               \
	} while (0)

static int ping[2], pong[2];

static void *ponger(void *unused)
{
	char byte;

	(void)unused;
	while (read(ping[0], &byte, 1) == 1 && byte)
		if (write(pong[1], &byte, 1) != 1)
			break;
	return NULL;
}

static int micro(const char *self)
{
	static char block[1 << 16];
	char *nop[] = { (char *)self, "nop", NULL };
	char byte = 1, path[64];
	int fd, zero, fds[2];
	pthread_t thread;
	struct stat info;

	MICRO("getppid", 1, 1000000, syscall(SYS_getppid));
	zero = open("/dev/zero", O_RDONLY);
	if (zero >= 0) {
		MICRO("read-64B", 1, 300000, read(zero, block, 64));
		MICRO("read-64K", 1000, 20000, read(zero, block, sizeof(block)));
	}
	if (pipe(fds))
		die("pipe");
	MICRO("pipe-same-thread", 1, 200000, (write(fds[1], &byte, 1), read(fds[0], &byte, 1)));
	MICRO("stat-tmpfs", 1, 100000, stat("/work", &info));
	MICRO("stat-image", 1, 100000, stat("/usr/bin/env", &info));
	MICRO("create-unlink", 1000, 2000, {
		snprintf(path, sizeof(path), "/work/f%ld", i % 16);
		fd = open(path, O_CREAT | O_WRONLY, 0644);
		close(fd);
		unlink(path);
	});
	fd = open("/work/file", O_CREAT | O_RDWR | O_TRUNC, 0644);
	MICRO("write-tmpfs-64K", 1000, 1000, pwrite(fd, block, sizeof(block), (i % 256) << 16));
	MICRO("read-tmpfs-64K", 1000, 1000, pread(fd, block, sizeof(block), (i % 256) << 16));
	close(fd);
	unlink("/work/file");
	/* A round trip between two threads that sleep: two wakeups. */
	if (pipe(ping) || pipe(pong) || pthread_create(&thread, NULL, ponger, NULL))
		die("thread");
	byte = 1;
	MICRO("wakeup-round-trip", 1000, 5000,
	      if (write(ping[1], &byte, 1) != 1 || read(pong[0], &byte, 1) != 1) die("ping"));
	byte = 0;
	write(ping[1], &byte, 1);
	pthread_join(thread, NULL);
	MICRO("spawn-wait", 1000, 200, run(nop));
	return 0;
}

int main(int argc, char **argv)
{
	if (argc > 3 && !strcmp(argv[1], "time"))
		return time_command(argc - 2, argv + 2);
	if (argc == 4 && !strcmp(argv[1], "serve"))
		return serve(atoi(argv[2]), argv[3]);
	if (argc == 2 && !strcmp(argv[1], "micro"))
		return micro(argv[0]);
	if (argc == 2 && !strcmp(argv[1], "nop"))
		return 0;
	if (argc == 2 && !strcmp(argv[1], "clock")) {
		printf("%lld\n", now(CLOCK_REALTIME));
		return 0;
	}
	fprintf(stderr, "usage: bench time NAME COMMAND... | serve PORT DIRECTORY | micro\n");
	return 2;
}
