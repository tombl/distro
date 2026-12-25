#define _GNU_SOURCE
#include "test.h"
#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#define BIG 200000
static _Atomic int stop; static _Atomic unsigned ops;
static void churn(int n) { for (int i = 0; i < n; i++) { char *p = malloc(BIG + i % 7 * 4096); if (p) { *p = 1; char *q = realloc(p, 2 * BIG); free(q ? q : p); } } }
static void *hammer(void *a) { (void)a; while (!stop) { churn(1); ops++; } return 0; }
static int child_exits(void *a) { churn((int)(intptr_t)a); _exit(0); }
static int child_forever(void *a) { (void)a; for (;;) churn(1); }
static char stack[256 * 1024] __attribute__((aligned(16)));
static int spawn(int (*f)(void *), int flags, int arg) { int pid = clone(f, stack + sizeof stack, flags | SIGCHLD, (void *)(intptr_t)arg); if (pid < 0) test_perror("clone"); return pid; }
static void progress(const char *what, int round) {
	for (int i = 0; i < 2; i++) { unsigned was = ops; for (int ms = 0; ops - was < 8; ms++) { if (ms > 5000) { printf("HUNG %s after %d children\n", what, round); fflush(stdout); test_fail("hung"); } usleep(1000); } }
}
int main(void) {
	pthread_t t[3]; int st;
	for (int i = 0; i < 3; i++) if (pthread_create(&t[i], 0, hammer, 0)) test_fail("pthread_create");
	for (int i = 0; i < 400; i++) { int p = spawn(child_exits, CLONE_VM | CLONE_VFORK, i % 5); waitpid(p, &st, 0); if (st) test_fail("vfork child"); if (i % 20 == 0) progress("vfork", i); }
	printf("OK vfork children that allocate and exit: 400\n");
	for (int i = 0; i < 400; i++) { int p = spawn(child_exits, CLONE_VM, i % 5); waitpid(p, &st, 0); if (st) test_fail("CLONE_VM child"); if (i % 20 == 0) progress("clone-vm", i); }
	printf("OK CLONE_VM children that allocate and exit: 400\n"); fflush(stdout);
	for (int i = 0; i < 300; i++) { int p = spawn(child_forever, CLONE_VM, 0); usleep(200 + i * 37 % 1500); kill(p, SIGKILL); waitpid(p, &st, 0); progress("killed", i); }
	printf("OK children killed while allocating: 300\n");
	stop = 1; for (int i = 0; i < 3; i++) pthread_join(t[i], 0);
	test_pass();
}
