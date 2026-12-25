// Exercise real musl hooks in a deliberately single-threaded fork wrapper.
// No changes to the libc tree. The intrinsic is beneath the POSIX boundary.
#define _GNU_SOURCE
#include <sys/types.h>
#include <signal.h>
#include <unistd.h>
#include <pthread.h>
#include <stdlib.h>
#include <stdio.h>

extern __attribute__((import_module("lowland"),import_name("fork"))) pid_t split(void);
extern void __fork_handler(int), __post_Fork(int);
extern void __block_all_sigs(void *), __restore_sigs(void *);
extern volatile int __abort_lock[];
extern void __lock(volatile int *);
static volatile sig_atomic_t caught;
static volatile int history;
static void received(int sig) { caught = sig; }
static void prepared(void) { history = 10*history+1; }
static void returned(void) { history = 10*history+2; }
static void inherited(void) { history = 10*history+3; }

static void register_hooks(void)
{
	if (signal(SIGUSR1,received)==SIG_ERR || pthread_atfork(prepared,returned,inherited)) _exit(63);
}
__attribute__((noinline)) static void before(sigset_t *saved)
{
	__fork_handler(-1);
	__block_all_sigs(saved);
	__lock(__abort_lock);
}
__attribute__((noinline)) static pid_t after(int pid, sigset_t *saved)
{
	__post_Fork(pid);
	__restore_sigs(saved);
	__fork_handler(!pid);
	if (history != (pid?12:13)) _exit(64);
	// musl raise uses its TCB's tid. Without __post_Fork this would deliver
	// the child's SIGUSR1 to the parent.
	if (raise(SIGUSR1) || caught != SIGUSR1) _exit(65);
	printf("atfork pid=%d history=%d caught=%d\n",getpid(),history,caught);
	fflush(stdout);
	return pid;
}
__attribute__((noinline,used)) pid_t fork(void)
{
	sigset_t saved;
	before(&saved);
	pid_t pid=split();
	return after(pid,&saved);
}

#define LIBC_PROBE
#include "demo.c"
#include <string.h>

KEEP int check_main(int argc, char **argv, int code)
{
	if (argc != 2 || strcmp(argv[1], "fork-argv-proof")) _exit(67);
	printf("C main resumed pid=%d argc=%d argv[1]=%s exit=%d\n",
		getpid(), argc, argv[1], code);
	return code;
}
int main(int argc, char **argv)
{
	int n = setup();
	int code = run(n);
	return check_main(argc, argv, code);
}
