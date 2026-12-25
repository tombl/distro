// A wasm trap in user code is a SIGSEGV that no process survives: a debugger
// sees it delivered, and neither the debugger nor the signal's disposition can
// save the process.
#define _GNU_SOURCE
#include "test.h"

#include <pthread.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <sys/mount.h>
#include <sys/ptrace.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

// PF_SIGNALED in the kernel's flags, which /proc/<pid>/stat shows.
#define KILLED_BY_SIGNAL 0x400

static volatile int depth;
static volatile int peeked = 0x5eed1234;

// Keeps nothing on the stack in linear memory, so that the engine's own call
// stack is what runs out.
static __attribute__((noinline)) int recurse(int n)
{
	depth = n;
	if (n < 0)
		return 0;
	return recurse(n + 1) + depth;
}

static void overflow(void)
{
	depth = recurse(0);
}

static void unreachable(void)
{
	__builtin_trap();
}

static void out_of_bounds(void)
{
	*(volatile int *)(UINTPTR_MAX - 15) = 1;
}

static void (*volatile trap)(void);

static void trace_me(void)
{
	if (ptrace(PTRACE_TRACEME, 0, 0, 0) == -1)
		_exit(2);
}

// Trapping again would hide that this ran, so say so in the exit status.
static void on_segv(int sig)
{
	(void)sig;
	_exit(4);
}

static void catch_segv(void)
{
	const struct sigaction action = { .sa_handler = on_segv };

	if (sigaction(SIGSEGV, &action, NULL) == -1)
		_exit(2);
}

static void ignore_segv(void)
{
	signal(SIGSEGV, SIG_IGN);
}

static void block_segv(void)
{
	sigset_t set;

	sigemptyset(&set);
	sigaddset(&set, SIGSEGV);
	if (sigprocmask(SIG_BLOCK, &set, NULL) == -1)
		_exit(2);
}

static void *trap_thread(void *unused)
{
	(void)unused;
	trap();
	return NULL;
}

static void *blocked_thread(void *unused)
{
	(void)unused;
	for (;;)
		pause();
}

static void start(void *(*fn)(void *))
{
	pthread_t thread;

	if (pthread_create(&thread, NULL, fn, NULL) != 0)
		_exit(2);
}

static void after_a_syscall(void)
{
	getppid();
	trap();
}

static void handled(void)
{
	catch_segv();
	trap();
}

static void ignored(void)
{
	ignore_segv();
	trap();
}

static void blocked(void)
{
	block_segv();
	trap();
}

static void blocked_and_handled(void)
{
	catch_segv();
	block_segv();
	trap();
}

static void trap_in_handler(int sig)
{
	(void)sig;
	trap();
}

static void in_a_handler(void)
{
	signal(SIGUSR1, trap_in_handler);
	raise(SIGUSR1);
}

static void traced(void)
{
	trace_me();
	trap();
}

static void traced_and_handled(void)
{
	catch_segv();
	trace_me();
	trap();
}

static void traced_and_blocked(void)
{
	block_segv();
	trace_me();
	trap();
}

static void beside_waiting_threads(void)
{
	start(blocked_thread);
	start(trap_thread);
	blocked_thread(NULL);
}

static void *traced_thread(void *unused)
{
	(void)unused;
	trace_me();
	trap();
	return NULL;
}

static void traced_beside_waiting_threads(void)
{
	start(blocked_thread);
	start(traced_thread);
	blocked_thread(NULL);
}

// Set by the debugger once a thread has stopped on its trap, and answered here.
static volatile long install_handler, handler_installed;

static void *late_handler_thread(void *unused)
{
	(void)unused;
	while (!install_handler)
		nanosleep(&(struct timespec){ .tv_nsec = 1000 * 1000 }, NULL);
	catch_segv();
	handler_installed = 1;
	return blocked_thread(NULL);
}

static void traced_beside_late_handler(void)
{
	start(late_handler_thread);
	start(traced_thread);
	blocked_thread(NULL);
}

static int clone_entry(void *run)
{
	((void (*)(void))run)();
	return 3;
}

enum tracer {
	NONE,
	// Deliver the signal, or suppress it.
	DELIVER,
	SUPPRESS,
};

static const struct scenario {
	const char *name;
	// What the child runs, or if NULL, it traps before it makes any syscall.
	void (*run)(void);
	int clone_flags;
	enum tracer tracer;
	// Another thread than the main one traps, whose own flags waitid() hides.
	bool other_thread;
	// The process handles SIGSEGV only once the debugger has seen it.
	bool late_handler;
} scenarios[] = {
	{ "clone, before any syscall" },
	{ "clone sharing memory, before any syscall", .clone_flags = CLONE_VM },
	{ "after a syscall", after_a_syscall },
	{ "handled", handled },
	{ "ignored", ignored },
	{ "blocked", blocked },
	{ "blocked and handled", blocked_and_handled },
	{ "in a signal handler", in_a_handler },
	{ "thread beside waiting ones", beside_waiting_threads,
	  .other_thread = true },
	{ "traced", traced, .tracer = DELIVER },
	{ "traced and handled", traced_and_handled, .tracer = DELIVER },
	{ "traced and blocked", traced_and_blocked, .tracer = DELIVER },
	{ "traced thread beside waiting ones", traced_beside_waiting_threads,
	  .tracer = DELIVER, .other_thread = true },
	{ "traced thread, handled late", traced_beside_late_handler,
	  .tracer = DELIVER, .other_thread = true, .late_handler = true },
	{ "suppressed", traced, .tracer = SUPPRESS },
	{ "suppressed and handled", traced_and_handled, .tracer = SUPPRESS },
	{ "suppressed in a thread beside waiting ones",
	  traced_beside_waiting_threads, .tracer = SUPPRESS,
	  .other_thread = true },
};

static const struct {
	const char *name;
	void (*run)(void);
} traps[] = {
	{ "overflow", overflow },
	{ "unreachable", unreachable },
	{ "out-of-bounds", out_of_bounds },
};

#define COUNT(array) (sizeof(array) / sizeof((array)[0]))

static bool report(const struct scenario *scenario, const char *trap_name,
		   const char *problem, long value)
{
	printf("FAIL %s: %s: %s (%#lx)\n", scenario->name, trap_name, problem,
	       value);
	return false;
}

static long flags_of(pid_t pid)
{
	char path[32], line[512], *field;
	size_t length;
	FILE *file;

	snprintf(path, sizeof(path), "/proc/%d/stat", (int)pid);
	file = fopen(path, "r");
	if (!file)
		test_perror(path);
	length = fread(line, 1, sizeof(line) - 1, file);
	line[length] = '\0';
	fclose(file);

	// The flags are field 9; the name, field 2, may contain spaces.
	field = strrchr(line, ')');
	for (int i = 2; field && i < 9; i++)
		field = strchr(field + 1, ' ');
	if (!field)
		test_fail("cannot parse /proc/<pid>/stat");
	return strtol(field + 1, NULL, 10);
}

// Waits, but not for ever, for any child to stop or die, leaving it waitable.
static bool wait_child(siginfo_t *info)
{
	for (int i = 0; i < 2000; i++) {
		info->si_pid = 0;
		if (waitid(P_ALL, 0, info, WEXITED | WSTOPPED | WNOWAIT | WNOHANG | __WALL) == -1)
			test_perror("waitid");
		if (info->si_pid != 0)
			return true;
		nanosleep(&(struct timespec){ .tv_nsec = 10 * 1000 * 1000 }, NULL);
	}
	return false;
}

// The debugger's part: sees the signal once, and lets it through or not.
static bool trace(const struct scenario *scenario, const char *trap_name)
{
	siginfo_t info, signal_info;
	int status;
	long word;
	pid_t tid;

	if (!wait_child(&info))
		return report(scenario, trap_name, "still running", 0);
	if (info.si_code != CLD_TRAPPED)
		return report(scenario, trap_name, "no stop, but si_code",
			      info.si_code);
	tid = info.si_pid;
	if (waitpid(tid, &status, __WALL) != tid)
		test_perror("waitpid stop");
	if (!WIFSTOPPED(status) || WSTOPSIG(status) != SIGSEGV)
		return report(scenario, trap_name, "stopped with status", status);

	if (ptrace(PTRACE_GETSIGINFO, tid, 0, &signal_info) == -1)
		test_perror("PTRACE_GETSIGINFO");
	if (signal_info.si_signo != SIGSEGV || signal_info.si_code != SI_KERNEL)
		return report(scenario, trap_name, "si_code", signal_info.si_code);
	if (signal_info.si_addr != NULL)
		return report(scenario, trap_name, "si_addr",
			      (long)signal_info.si_addr);

	errno = 0;
	word = ptrace(PTRACE_PEEKDATA, tid, &peeked, 0);
	if (errno)
		test_perror("PTRACE_PEEKDATA");
	if (word != peeked)
		return report(scenario, trap_name, "peeked", word);

	if (scenario->late_handler) {
		if (ptrace(PTRACE_POKEDATA, tid, &install_handler, (void *)1) == -1)
			test_perror("PTRACE_POKEDATA");
		do {
			nanosleep(&(struct timespec){ .tv_nsec = 1000 * 1000 }, NULL);
			errno = 0;
			word = ptrace(PTRACE_PEEKDATA, tid, &handler_installed, 0);
			if (errno)
				test_perror("PTRACE_PEEKDATA");
		} while (!word);
	}

	if (ptrace(PTRACE_CONT, tid, 0,
		   (void *)(intptr_t)(scenario->tracer == DELIVER ? SIGSEGV : 0)) == -1)
		test_perror("PTRACE_CONT");
	return true;
}

static bool check(const struct scenario *scenario, const char *trap_name)
{
	static char stack[64 * 1024] __attribute__((aligned(16)));
	siginfo_t info;
	int status;
	bool ok = true;
	long flags;
	pid_t pid;

	pid = clone(clone_entry, stack + sizeof(stack),
		    scenario->clone_flags | SIGCHLD,
		    (void *)(scenario->run ? scenario->run : trap));
	if (pid == -1)
		test_perror("clone");

	if (scenario->tracer != NONE)
		ok = trace(scenario, trap_name);

	// A traced thread is waited for apart from its process.
	for (;;) {
		if (!wait_child(&info)) {
			ok = report(scenario, trap_name, "still running", 0);
			kill(pid, SIGKILL);
			continue;
		}
		if (info.si_code == CLD_TRAPPED || info.si_code == CLD_STOPPED) {
			ok = report(scenario, trap_name, "stopped again with",
				    info.si_status);
			kill(pid, SIGKILL);
			waitpid(info.si_pid, &status, __WALL | WNOHANG);
			continue;
		}
		if (info.si_pid == pid)
			break;
		if (waitpid(info.si_pid, &status, __WALL) == -1)
			test_perror("waitpid thread");
	}

	flags = flags_of(pid);
	if (waitpid(pid, &status, __WALL) != pid)
		test_perror("waitpid");
	if (!WIFSIGNALED(status) || WTERMSIG(status) != SIGSEGV)
		ok = report(scenario, trap_name, "want SIGSEGV, not status", status);
	// A suppressed signal was not delivered, so it did not do the killing.
	if (scenario->tracer != SUPPRESS && !scenario->other_thread &&
	    !(flags & KILLED_BY_SIGNAL))
		ok = report(scenario, trap_name, "not killed by a signal: flags",
			    flags);
	if (ok)
		printf("ok %s: %s\n", scenario->name, trap_name);
	return ok;
}

int main(void)
{
	int failures = 0;

	setvbuf(stdout, NULL, _IONBF, 0);
	if (mount("proc", "/proc", "proc", 0, NULL) == -1 && errno != EBUSY)
		test_perror("mount /proc");

	for (size_t i = 0; i < COUNT(scenarios); i++) {
		for (size_t j = 0; j < COUNT(traps); j++) {
			trap = traps[j].run;
			failures += !check(&scenarios[i], traps[j].name);
		}
	}
	if (failures)
		test_fail("a trap was not a fatal SIGSEGV");

	test_pass();
}
