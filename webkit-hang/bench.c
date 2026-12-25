// Prints "name value" lines; every value is a time, lower is better.
#define _GNU_SOURCE
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
extern char **environ;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
static volatile unsigned long spins;
static void *nop(void *a) { return a; }
static void on(int s) { (void)s; }
static void *work(void *a) { unsigned long x = 1; for (unsigned long i = 0; i < 4000000000ul; i++) x = x * 6364136223846793005UL + 1442695040888963407UL; *(unsigned long *)a = x; return 0; }
static int p1[2], p2[2];
static void *echo(void *a) { char c; while (read(p1[0], &c, 1) == 1) write(p2[1], &c, 1); return a; }
int main(int argc, char **argv)
{
	if (argc > 1) return 0;
	double t; char buf[4096] = {0}, c = 0; int fds[2];
	t = now(); for (int i = 0; i < 1000000; i++) syscall(SYS_getppid); printf("getppid_ns %.1f\n", (now() - t) / 1e6);
	pipe(fds);
	t = now(); for (int i = 0; i < 200000; i++) { write(fds[1], buf, 64); read(fds[0], buf, 64); } printf("pipe64_ns %.1f\n", (now() - t) / 2e5);
	int z = open("/dev/zero", O_RDONLY);
	t = now(); for (int i = 0; i < 200000; i++) read(z, buf, 4096); printf("read4k_ns %.1f\n", (now() - t) / 2e5);
	signal(SIGUSR1, on);
	t = now(); for (int i = 0; i < 100000; i++) raise(SIGUSR1); printf("signal_ns %.1f\n", (now() - t) / 1e5);
	pthread_t th; pipe(p1); pipe(p2); pthread_create(&th, 0, echo, 0);
	t = now(); for (int i = 0; i < 20000; i++) { write(p1[1], &c, 1); read(p2[0], &c, 1); } printf("pingpong_us %.2f\n", (now() - t) / 2e7);
	close(p1[1]); pthread_join(th, 0);
	t = now(); for (int i = 0; i < 50; i++) { pthread_create(&th, 0, nop, 0); pthread_join(th, 0); } printf("thread_ms %.3f\n", (now() - t) / 5e7);
	t = now(); for (int i = 0; i < 30; i++) { char *av[] = { "bench", "x", 0 }; pid_t pid; int st; posix_spawn(&pid, "/bin/bench", 0, 0, av, environ); waitpid(pid, &st, 0); } printf("spawn_ms %.3f\n", (now() - t) / 3e7);
	unsigned long r[2];
	t = now(); work(&r[0]); printf("compute1_ms %.1f\n", (now() - t) / 1e6);
	t = now(); pthread_create(&th, 0, work, &r[1]); work(&r[0]); pthread_join(th, 0); printf("compute2_ms %.1f\n", (now() - t) / 1e6);
	return 0;
}
