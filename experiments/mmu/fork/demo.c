// Standalone static C program linked with Lowland musl.
#define _GNU_SOURCE
#include <sys/wait.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <unistd.h>
#include <errno.h>

#define KEEP __attribute__((noinline,used))

struct state {
	int before, after, parent, child;
};
static struct state *events;
static volatile int *private;
static _Thread_local volatile int tls = 11;
static volatile int issued;
static int parent;

KEEP int finish_leaf(int,int,int);
#ifndef LIBC_PROBE
extern __attribute__((import_module("lowland"), import_name("fork"))) pid_t fork(void);
#endif
KEEP int finish_run(int,int,volatile int *);


KEEP int leaf(int n)
{
	__atomic_fetch_add(&events->before, 1, __ATOMIC_SEQ_CST);
	issued++;
	int live = *private + n;
	int pid = fork();
	__atomic_fetch_add(&events->after, 1, __ATOMIC_SEQ_CST);
	return finish_leaf(pid, n, live);
}

KEEP int middle(volatile int *address, int n)
{
	int x = n + *private;
	*address = leaf(x + 11);
	return *address ^ x;
}

KEEP int run(int n)
{
	volatile int stack[3] = {n, -1, n + 17};
	int live = n + *private;
	int got = middle(&stack[1], n);
	return finish_run(got, live, stack);
}

KEEP int finish_leaf(int pid, int n, int live)
{
	if (pid < 0 || n != 123 || live != 223 || issued != 1 ||
	    *private != 100 || tls != 11) _exit(51);
	if (!pid) {
		if (getppid() != parent || getpid() == parent) _exit(52);
		events->child = getpid();
		*private = 71;
		tls = 21;
		return 777;
	}
	*private = 72;
	tls = 22;
	events->parent = pid;
	int status;
	if (waitpid(pid, &status, 0) != pid || !WIFEXITED(status) || WEXITSTATUS(status) != 27) {
		printf("bad child %d status %d\n", pid, status);
		fflush(stdout);
		_exit(53);
	}
	return 888;
}

KEEP int finish_run(int got, int live, volatile int *stack)
{
	int child = getpid() != parent;
	int expected = child ? 777 : 888;
	if (stack[0] != 12 || stack[1] != expected || stack[2] != 29 || live != 112 ||
	    got != (expected ^ 112) || *private != (child ? 71 : 72) ||
	    tls != (child ? 21 : 22) || issued != 1) return 54;
	if (child) return 27;
	printf("fork ppid=%d child=%d wait=%d before=%d after=%d private=%d tls=%d got=%d\n",
		parent, events->child, events->parent, events->before, events->after,
		*private, tls, got);
	return !(events->before == 1 && events->after == 2 &&
		  events->parent == events->child && events->child > 0);
}

KEEP int setup(void)
{
#ifdef LIBC_PROBE
	register_hooks();
#endif
	events = mmap(NULL, 65536, PROT_READ|PROT_WRITE, MAP_SHARED|MAP_ANONYMOUS, -1, 0);
	private = mmap(NULL, 65536, PROT_READ|PROT_WRITE, MAP_PRIVATE|MAP_ANONYMOUS, -1, 0);
	if (events == MAP_FAILED || private == MAP_FAILED) _exit(42);
	*private = 100;
	parent = getpid();
	return 12;
}

#ifndef LIBC_PROBE
int main(void)
{
	return run(setup());
}
#endif
