// Scratch benchmark, run as /init. Prints nanoseconds per operation to the kernel log.
#define _GNU_SOURCE
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>
static int kmsg;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
static void say(const char *k, double v) { char b[80]; int n = snprintf(b, sizeof b, "<5>BENCH %s %.1f\n", k, v); write(kmsg, b, n); }
static int a[2], b[2];
static void *echo(void *x) { char c; while (read(a[0], &c, 1) == 1) write(b[1], &c, 1); return x; }
int main(void) {
	char buf[64] = {0};
	int p[2];
	mkdir("/dev", 0755);
	mount("dev", "/dev", "devtmpfs", 0, 0);
	kmsg = open("/dev/kmsg", O_WRONLY);
	say("up", 1);
	pipe(p); pipe(a); pipe(b);
	for (int r = 0; r < 7; r++) {
		int n = 200000; double t = now();
		for (int i = 0; i < n; i++) syscall(SYS_getppid);
		say("getppid", (now() - t) / n);
		n = 60000; t = now();
		for (int i = 0; i < n; i++) { write(p[1], buf, 64); read(p[0], buf, 64); }
		say("pipe64", (now() - t) / n);
	}
	pthread_t th;
	if (pthread_create(&th, 0, echo, 0)) say("nothread", 0);
	for (int r = 0; r < 7; r++) {
		int n = 5000; double t = now(); char c = 0;
		for (int i = 0; i < n; i++) { write(a[1], &c, 1); read(b[0], &c, 1); }
		say("switch", (now() - t) / n / 2);
	}
	say("done", 1);
	for (;;) pause();
}
