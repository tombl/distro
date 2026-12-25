#define _GNU_SOURCE
#include <sys/wait.h>
#include <sys/mman.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <unistd.h>
#include <stdatomic.h>

#define KEEP __attribute__((noinline,used))
extern __attribute__((import_module("lowland"), import_name("fork"))) pid_t fork(void);

struct audit {
	_Atomic int before[2], after[2], masks, activated;
	int pids[4];
};
static struct audit *shared;
static volatile int *private;
static _Thread_local volatile int tls = 100;
static pid_t kids[2];

KEEP int finish_leaf(int pid, int stage, int before)
{
	if (pid < 0 || before != *private || tls != before + 100) _exit(31);
	kids[stage] = pid;
	*private += (!pid + 1) << (2*stage);
	tls = *private + 100;
	atomic_fetch_add(&shared->after[stage], 1);
	return !pid;
}

KEEP int leaf(int stage)
{
	atomic_fetch_add(&shared->before[stage], 1);
	int retained = *private;
	int pid = fork();
	return finish_leaf(pid, stage, retained);
}

KEEP int middle(volatile int *out, int seed)
{
	out[0] = leaf(seed - 12);
	out[1] = leaf(seed - 11);
	return 2*out[0] + out[1];
}

static void reap(pid_t pid)
{
	int status;
	if (pid && (waitpid(pid, &status, 0) != pid || !WIFEXITED(status) || WEXITSTATUS(status))) {
		printf("tree failed child pid=%d status=%d\n", pid, status);
		exit(32);
	}
}

KEEP int finish_run(int code, int key, volatile int *out)
{
	if (key != 12 || out[0] != !kids[0] || out[1] != !kids[1] ||
	    code != 2*out[0] + out[1] || *private != 5 + out[0] + 4*out[1] ||
	    tls != *private + 100) return 33;
	shared->pids[code] = getpid();
	atomic_fetch_or(&shared->masks, 1<<code);
	atomic_fetch_add(&shared->activated, 1);
	reap(kids[1]);
	if (kids[1]) reap(kids[0]);
	if (code) return 0;
	printf("tree pids=%d,%d,%d,%d before=%d,%d after=%d,%d activated=%d masks=%x\n",
		shared->pids[0],shared->pids[1],shared->pids[2],shared->pids[3],
		shared->before[0],shared->before[1],shared->after[0],shared->after[1],
		shared->activated,shared->masks);
	return !(shared->before[0] == 1 && shared->before[1] == 2 &&
		shared->after[0] == 2 && shared->after[1] == 4 &&
		shared->masks == 15 && shared->activated == 4);
}

KEEP int run(int n)
{
	volatile int out[2];
	int retained = n + *private;
	int code = middle(out, n);
	return finish_run(code, retained, out);
}

int main(void)
{
	shared = mmap(NULL, 65536, PROT_READ|PROT_WRITE, MAP_SHARED|MAP_ANONYMOUS, -1, 0);
	private = mmap(NULL, 65536, PROT_READ|PROT_WRITE, MAP_PRIVATE|MAP_ANONYMOUS, -1, 0);
	if (shared == MAP_FAILED || private == MAP_FAILED) return 42;
	*private = 0;
	return run(12);
}
