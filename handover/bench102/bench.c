// Prints "name value-in-ns" lines; for timers "timer-<C> <lateness ns>" per round.
#define _GNU_SOURCE
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <fcntl.h>
#include <time.h>
#include <unistd.h>
extern char **environ;
static long long now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000000000LL + t.tv_nsec; }
#define ROUNDS 11
#define MICRO(name, n, body) do { for (int r = 0; r < ROUNDS; r++) { long long s = now(); for (long i = 0; i < (n); i++) { body; } \
	long long e = now(); if (r > 1) printf("%s %.2f\n", name, (double)(e - s) / (n)); } } while (0)
static void die(const char *w) { perror(w); exit(1); }
static void run(char **argv) { pid_t p; int st; if (posix_spawn(&p, argv[0], 0, 0, argv, environ)) die("spawn"); if (waitpid(p, &st, 0) != p || st) die("child"); }
static volatile long long fired;
static void alarmed(int s) { (void)s; fired = now(); }
static volatile uint32_t sink;
__attribute__((noinline)) static void spin(long n) { uint32_t x = sink; for (long i = 0; i < n; i++) x = x * 1664525u + 1013904223u + (x >> 7); sink = x; }
int main(int argc, char **argv)
{
	static char buf[64];
	setvbuf(stdout, 0, _IOFBF, 1 << 16);
	if (argc > 1 && !strcmp(argv[1], "micro")) {
		int z = open("/dev/zero", O_RDONLY), p[2];
		if (z < 0 || pipe(p)) die("open");
		MICRO("getppid", 500000, syscall(SYS_getppid));
		MICRO("read64", 200000, if (read(z, buf, 64) != 64) die("read"));
		MICRO("pipe64", 100000, if (write(p[1], buf, 64) != 64 || read(p[0], buf, 64) != 64) die("pipe"));
		static const long ns[] = { 50000, 1000000, 10000000 };
		static const char *nn[] = { "sleep50us", "sleep1ms", "sleep10ms" };
		for (int k = 0; k < 3; k++) for (int i = 0; i < 40; i++) { struct timespec t = { 0, ns[k] }; long long s = now(); nanosleep(&t, 0); long long e = now(); if (i > 4) printf("%s %lld\n", nn[k], e - s); }
	} else if (argc > 1 && !strcmp(argv[1], "spawn")) {
		char *no[] = { "/bin/noop", 0 }, *bb[] = { "/bin/busybox", "true", 0 };
		for (int i = 0; i < 25; i++) { long long s = now(); run(no); long long e = now(); if (i > 4) printf("noop %lld\n", e - s); }
		for (int i = 0; i < 25; i++) { long long s = now(); run(bb); long long e = now(); if (i > 4) printf("busybox-true %lld\n", e - s); }
		long long s = now(); for (int i = 0; i < 200; i++) run(no); printf("spawn200 %lld\n", now() - s);
	} else if (argc > 1 && !strcmp(argv[1], "timer")) {
		static const int c[] = { 50, 500, 2000, 5000 }, n[] = { 100, 50, 30, 30 };
		struct sigaction a = { .sa_handler = alarmed }; sigaction(SIGALRM, &a, 0);
		for (int i = 0; i < 20; i++) spin(1000000);              /* until the engine has optimized it */
		double best = 1e30; for (int i = 0; i < 20; i++) { long long s = now(); spin(2000000); double d = (double)(now() - s) / 2000000; if (d < best) best = d; }
		printf("ns-per-spin %.4f\n", best);
		for (int k = 0; k < 4; k++) { long count = c[k] * 1000 / best;
			for (int i = 0; i < n[k]; i++) { struct itimerval t = { .it_value = { 0, 10000 } }; fired = 0; long long s = now();
				if (setitimer(ITIMER_REAL, &t, 0)) die("setitimer");
				while (!fired) { spin(count); syscall(SYS_getppid); }
				printf("timer-%d %lld\n", c[k], fired - s - 10000000); } }
	} else { puts("ready"); }
	return 0;
}
