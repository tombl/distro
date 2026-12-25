// Recursion and indirect-call fixture. Each staged call to run() is a new
// independent process root. Only the coordinator (parent) advances the timer.
#define _GNU_SOURCE
#include <sys/mman.h>
#include <sys/wait.h>
#include <sys/syscall.h>
#include <time.h>
#include <stdlib.h>
#include <stdio.h>
#include <signal.h>
#include <stdint.h>
#include <unistd.h>

#define KEEP __attribute__((noinline,used))
extern __attribute__((import_module("lowland"), import_name("fork"))) pid_t fork(void);
enum { N = 41, HOT = 10000 };
static volatile int enabled;
static volatile int seed=112;
static int depth;
static uint64_t t0, returned;
static volatile uint64_t *arrived;
static int pid;

static uint64_t tick(void)
{
	struct timespec ts;
	if (clock_gettime(CLOCK_MONOTONIC,&ts)) _exit(90);
	return 1000000000ULL*ts.tv_sec + ts.tv_nsec;
}
KEEP int measure(void) { return enabled; }
KEEP int fork_start(void)
{
	if (enabled) t0=tick();
	return 1;
}
KEEP int finish_leaf(int val, int keep, int n)
{
	if (enabled) {
		if (val < 0 || n != -1 || keep != 111) _exit(91);
		pid = val;
		if (pid) returned=tick();
		else *arrived=tick();
	}
	return keep + val;
}
KEEP int leaf(int n)
{
	int keep = n + seed;
	n *= fork_start();
	int val = fork();
	return finish_leaf(val, keep, n);
}
KEEP int middle(int);
static int (*volatile calls[2])(int) = {leaf,middle};
KEEP int middle(int n)
{
	volatile int local = n + seed;
	int result = calls[n != 0](n-1);
	return result + local;
}
KEEP int finish_run(int got, int n, int live)
{
	if (!enabled) return got;
	if (n!=depth || live != 112 || got != 111 + pid + 112*(n+1) + n*(n+1)/2)
		_exit(92);
	return pid ? 0 : 27;
}
KEEP int run(int n)
{
	int live = seed;
	int result = middle(n);
	return finish_run(result, n, live);
}
static void direct_child(void *arg)
{
	*arrived=tick();
	_exit(27);
}
KEEP int direct(void)
{
	return syscall(SYS_clone, direct_child, 0, SIGCHLD, 0, 0, 0);
}
int main(void)
{
	// The coordinator times direct private clone versus captured control.
	arrived = mmap(NULL, 65536, PROT_READ|PROT_WRITE, MAP_SHARED|MAP_ANONYMOUS, -1, 0);
	if (arrived == MAP_FAILED) return 40;
	const int depths[] = {0,14,62};
	for (int pass=0;pass<3;pass++) {
		depth=depths[pass];
		enabled=0;
		for(int i=-5;i<21;i++) {
			uint64_t start=tick();
			unsigned checksum=0;
			for(int j=0;j<HOT;j++) checksum+=run(depth);
			uint64_t end=tick();
			if (checksum != HOT*(112 + 112*(depth+1) + depth*(depth+1)/2)) return 93;
			if (i>=0) printf("hot %d %d %u\n",depth,i,(unsigned)(end-start)/HOT);
		}
		enabled=1;
		for(int i=-4;i<N;i++) {
			int status;
			*arrived=0;
			if (run(depth)) return 94;
			if (waitpid(pid,&status,0)!=pid || !WIFEXITED(status) || WEXITSTATUS(status)!=27) {
				printf("wait failed pid=%d status=%d\n",pid,status);
				return 95;
			}
			uint64_t end=tick();
			if (!*arrived || *arrived<t0) return 96;
			if (i>=0) printf("cold %d %d %u %u %u\n",depth,i,
				(unsigned)(returned-t0),(unsigned)(*arrived-t0),(unsigned)(end-t0));
		}
	}
	return 0;
}
