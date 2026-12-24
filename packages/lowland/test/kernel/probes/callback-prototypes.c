#define _GNU_SOURCE
#include "test.h"

#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <sys/wait.h>

/*
 * C programs hand libc callbacks whose type isn't quite the declared one, such
 * as pthread_mutex_unlock(), which returns an int, as a cleanup handler.
 * WebAssembly traps on a call whose type isn't the function's own, so libc has
 * to look.
 */
static volatile sig_atomic_t calls;

static void *no_parameter()
{
	calls++;
	return (void *)&calls;
}

static void no_result(void *argument)
{
	calls += argument == &calls;
}

static void neither()
{
	calls++;
}

static void signal_only(int signo)
{
	calls += signo == SIGUSR1;
}

static int destructor(void *value)
{
	return calls += value == &calls;
}

static int child()
{
	return 7;
}

static int initialize(void)
{
	return ++calls;
}

static int at_exit(void)
{
	test_pass();
}

static pthread_once_t once = PTHREAD_ONCE_INIT;
static pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_key_t key;

static void *clean_up(void *argument)
{
	if ((errno = pthread_setspecific(key, argument)) || (errno = pthread_mutex_lock(&mutex)))
		test_perror("start to clean up");
	pthread_cleanup_push((void (*)(void *))pthread_mutex_unlock, &mutex);
	pthread_cleanup_pop(1);
	if (pthread_mutex_trylock(&mutex) != 0)
		test_fail("popping the cleanup handler did not unlock the mutex");
	pthread_cleanup_push((void (*)(void *))pthread_mutex_unlock, &mutex);
	pthread_exit(0);
	pthread_cleanup_pop(0);
}

static void run(void *(*start)(void *), void *expected)
{
	pthread_t thread;
	void *result = &thread;
	int before = calls;

	if ((errno = pthread_create(&thread, 0, start, (void *)&calls)) ||
	    (errno = pthread_join(thread, &result)))
		test_perror("run a thread");
	if (calls != before + 1 || result != expected)
		test_fail("the thread did not run its start function");
}

static void handle(void (*handler)(int, siginfo_t *, void *))
{
	struct sigaction action = { .sa_sigaction = handler, .sa_flags = SA_SIGINFO };
	int before = calls;

	if (sigaction(SIGUSR1, &action, 0) == -1 || raise(SIGUSR1) != 0)
		test_perror("raise SIGUSR1");
	if (calls != before + 1)
		test_fail("the handler did not run");
}

static void run_child(int flags)
{
	static char stack[64 * 1024];
	int status;
	pid_t pid = clone((int (*)(void *))child, stack + sizeof(stack), flags | SIGCHLD, 0);

	if (pid == -1 || waitpid(pid, &status, 0) != pid)
		test_perror("clone");
	if (!WIFEXITED(status) || WEXITSTATUS(status) != 7)
		test_fail("the cloned child did not run its function");
}

int main(void)
{
	run((void *(*)(void *))no_parameter, (void *)&calls);
	run((void *(*)(void *))no_result, 0);
	run((void *(*)(void *))neither, 0);
	handle((void (*)(int, siginfo_t *, void *))signal_only);
	handle((void (*)(int, siginfo_t *, void *))neither);

	if ((errno = pthread_key_create(&key, (void (*)(void *))destructor)))
		test_perror("pthread_key_create");
	run(clean_up, 0);
	if (pthread_mutex_trylock(&mutex) != 0)
		test_fail("the thread's cleanup handler did not unlock the mutex");

	run_child(0);
	run_child(CLONE_VM | CLONE_VFORK);

	int before = calls;
	if ((errno = pthread_once(&once, (void (*)(void))initialize)) || calls != before + 1)
		test_fail("pthread_once() did not call its function");
	if (atexit((void (*)(void))at_exit) != 0)
		test_perror("atexit");
	return 1;
}
