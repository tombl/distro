#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <sys/stat.h>
#include <sys/sysinfo.h>
#include <sys/tmap.h>
#include <sys/wait.h>
#include <time.h>

/*
 * tmap() maps code onto slots of the function table, as mmap() maps a file
 * onto memory. A slot is a function pointer, and every thread has the same
 * function there. The code that this maps is tests/tmap-chunk.wat.
 */
#define CHUNK "/bin/tmap-chunk"
#define SLOTS 3

typedef int value_fn(void);

/* What the chunk keeps at its data address. */
struct chunk_data {
	int value;
	atomic_int signal;
};

static char chunk[4096];
static size_t chunk_size;

/* Maps the chunk from memory, as a JIT does. */
static tmap_slot map(struct chunk_data *data, tmap_slot at, int flags)
{
	return tmap(at, SLOTS, flags, -1, (off_t)(uintptr_t)chunk, chunk_size,
		    data);
}

static tmap_slot next(tmap_slot slot, int slots)
{
	return (tmap_slot)((uintptr_t)slot + slots);
}

static int call(tmap_slot slot)
{
	return ((value_fn *)slot)();
}

static void test_maps(void)
{
	static struct chunk_data one = { 1 }, two = { 2 }, three = { 3 };
	int fd = open(CHUNK, O_RDONLY | O_CLOEXEC);
	tmap_slot a, b;

	a = tmap(0, SLOTS, 0, fd, 0, chunk_size, &one);
	CHECK(a != TMAP_FAILED);
	close(fd);
	b = map(&two, 0, 0);
	CHECK(b == next(a, SLOTS));
	CHECK(call(a) == 1 && call(next(a, 1)) == 1);
	CHECK(call(b) == 2 && call(next(b, 1)) == 2);

	/* TMAP_FIXED replaces what is there, and only whole chunks go. */
	CHECK(map(&three, a, TMAP_FIXED) == a);
	CHECK(call(next(a, 1)) == 3 && call(b) == 2);
	CHECK(tunmap(a, 1, 0) == -1 && errno == EINVAL);
	CHECK(tunmap(a, SLOTS, 1) == -1 && errno == EINVAL);
	CHECK(call(a) == 3);

	/* What is unmapped is free again. */
	CHECK(tunmap(a, SLOTS, 0) == 0);
	CHECK(map(&one, 0, 0) == a);
	CHECK(tunmap(a, 2 * SLOTS, 0) == 0);

	/* A reservation keeps slots for later. */
	a = tmap(0, 100, TMAP_RESERVE, -1, 0, 0, 0);
	CHECK(a != TMAP_FAILED);
	b = map(&two, 0, 0);
	CHECK((uintptr_t)b >= (uintptr_t)a + 100);
	CHECK(tunmap(a, 100, 0) == 0 && tunmap(b, SLOTS, 0) == 0);
}

static int map_file(const char *path, size_t size)
{
	int fd = open(path, O_RDONLY | O_CLOEXEC), error = 0;
	struct stat st;

	CHECK(fd >= 0 && fstat(fd, &st) == 0);
	if (tmap(0, 1, 0, fd, 0, size ? size : st.st_size, 0) == TMAP_FAILED)
		error = errno;
	close(fd);
	return error;
}

static void test_refuses(void)
{
	off_t bytes = (off_t)(uintptr_t)chunk;

	/* It has a start function, writes to memory, or is not valid. */
	CHECK(map_file("/bin/start-function", 0) == ENOEXEC);
	CHECK(map_file("/bin/active-data", 0) == ENOEXEC);
	CHECK(map_file("/bin/invalid-code", 0) == ENOEXEC);
	CHECK(map_file(CHUNK, chunk_size - 1) == ENOEXEC);
	CHECK(map_file(CHUNK, chunk_size + 1) == ENOEXEC);
	CHECK(map_file("/bin", 100) == ENODEV);

	CHECK(tmap(0, 0, 0, -1, bytes, chunk_size, 0) == TMAP_FAILED &&
	      errno == EINVAL);
	CHECK(tmap(0, 1, 0, 99, 0, chunk_size, 0) == TMAP_FAILED &&
	      errno == EBADF);
	CHECK(tmap(0, 1, 0, -1, 0xfffffff0, chunk_size, 0) == TMAP_FAILED &&
	      errno == EFAULT);
	CHECK(tmap(0, 20000000, 0, -1, bytes, chunk_size, 0) == TMAP_FAILED &&
	      errno == ENOMEM);
	/* The program's own slots. */
	CHECK(map(0, (tmap_slot)3, TMAP_FIXED) == TMAP_FAILED &&
	      errno == EINVAL);
}

/* Runs fn in a process with a copy of this one's memory. */
static int run_copy(int (*fn)(void *), void *arg)
{
	static char stack[65536] __attribute__((aligned(16)));
	int status;
	pid_t pid = clone(fn, stack + sizeof(stack), SIGCHLD, arg);

	CHECK(pid > 0);
	CHECK(waitpid(pid, &status, 0) == pid);
	return status;
}

static int copy_calls(void *slot)
{
	struct chunk_data data = { 7 };
	tmap_slot mine;

	if (call((tmap_slot)slot) != 4)
		_exit(1);
	mine = map(&data, 0, 0);
	_exit(mine != TMAP_FAILED && call(mine) == 7 ? 0 : 2);
}

static int copy_calls_empty_slot(void *slot)
{
	call((tmap_slot)slot);
	_exit(0);
}

static void test_copies(void)
{
	static struct chunk_data data = { 4 };
	tmap_slot slot = map(&data, 0, 0);
	int status;

	CHECK(slot != TMAP_FAILED);
	CHECK(run_copy(copy_calls, (void *)slot) == 0);
	/* What the copy mapped is its own. */
	status = run_copy(copy_calls_empty_slot, (void *)next(slot, SLOTS));
	CHECK(WIFSIGNALED(status) && WTERMSIG(status) == SIGSEGV);
	CHECK(tunmap(slot, SLOTS, 0) == 0);
	status = run_copy(copy_calls_empty_slot, (void *)slot);
	CHECK(WIFSIGNALED(status) && WTERMSIG(status) == SIGSEGV);
}

static _Atomic(tmap_slot) shared;
static atomic_int running, stop;

/* Calls what shared points to, as soon as it does. */
static void *caller(void *arg)
{
	int calls = 0;

	running++;
	while (!stop) {
		tmap_slot slot = shared;

		if (slot && call(slot) != 5)
			test_fail("a thread called something else");
		calls += slot != 0;
		getppid();
	}
	return (void *)(intptr_t)calls;
}

/* Is asleep while others map code, then calls the last of it. */
static void *sleeper(void *arg)
{
	running++;
	while (!stop)
		usleep(1000);
	return (void *)(intptr_t)(call(shared) == 5);
}

static void test_threads(void)
{
	static struct chunk_data data = { 5 };
	pthread_t threads[3];
	tmap_slot first = 0;

	CHECK(!pthread_create(&threads[0], 0, caller, 0));
	CHECK(!pthread_create(&threads[1], 0, sleeper, 0));
	while (running < 2)
		usleep(100);
	for (int i = 0; i < 100; i++) {
		tmap_slot slot = map(&data, 0, 0);

		/* tmap() has returned, so every thread can call it. */
		CHECK(slot != TMAP_FAILED);
		shared = slot;
		if (!i)
			first = slot;
	}
	usleep(10000);
	stop = 1;
	/* A new thread has it all, too. */
	CHECK(!pthread_create(&threads[2], 0, sleeper, 0));
	for (int i = 0; i < 3; i++) {
		void *result;

		pthread_join(threads[i], &result);
		CHECK(result);
	}
	CHECK(tunmap(first, 100 * SLOTS, 0) == 0);
	running = stop = 0;
}

static int wake[2];

static void *sleeps_in_read(void *slot)
{
	char byte;

	CHECK(call((tmap_slot)slot) == 1);
	running++;
	CHECK(read(wake[0], &byte, 1) == 1);
	CHECK(call((tmap_slot)slot) == 2 && call(shared) == 5);
	return 0;
}

static unsigned long used_memory(void)
{
	struct sysinfo info;

	CHECK(sysinfo(&info) == 0);
	return (info.totalram - info.freeram) * info.mem_unit;
}

/* However long a thread sleeps, it costs little memory, and it catches up. */
static void test_sleeping_thread(void)
{
	static struct chunk_data one = { 1 }, two = { 2 }, five = { 5 };
	const int count = 500;
	tmap_slot first = map(&one, 0, 0);
	unsigned long before;
	pthread_t thread;

	CHECK(first != TMAP_FAILED && pipe(wake) == 0);
	CHECK(!pthread_create(&thread, 0, sleeps_in_read, (void *)first));
	while (!running)
		usleep(100);
	before = used_memory();
	CHECK(map(&two, first, TMAP_FIXED) == first);
	for (int i = 0; i < count; i++) {
		tmap_slot slot = map(&five, 0, 0);

		/* The thread never sees the first of these. */
		CHECK(slot != TMAP_FAILED && tunmap(slot, SLOTS, 0) == 0);
		shared = map(&five, 0, 0);
		CHECK(shared == slot);
	}
	CHECK(used_memory() < before + count * 16384);
	CHECK(write(wake[1], "", 1) == 1);
	pthread_join(thread, 0);
	CHECK(tunmap(first, (count + 1) * SLOTS, 0) == 0);
	close(wake[0]);
	close(wake[1]);
	shared = 0;
	running = 0;
}

static struct chunk_data handled;

static void *waits_for_signal(void *arg)
{
	running++;
	while (!handled.signal)
		pause();
	return 0;
}

static void test_handler(void)
{
	pthread_t thread;
	tmap_slot slot;

	CHECK(!pthread_create(&thread, 0, waits_for_signal, 0));
	while (!running)
		usleep(100);
	usleep(2000);
	/* The thread sleeps in pause(), and first needs the code to handle it. */
	slot = map(&handled, 0, 0);
	CHECK(slot != TMAP_FAILED);
	signal(SIGUSR1, (void (*)(int))next(slot, 2));
	pthread_kill(thread, SIGUSR1);
	pthread_join(thread, 0);
	CHECK(handled.signal == SIGUSR1);
	signal(SIGUSR1, SIG_DFL);
	CHECK(tunmap(slot, SLOTS, 0) == 0);
	running = 0;
}

/* Shares the memory of its parent, which is stopped once wake says so. */
static int maps_handler_for_parent(void *arg)
{
	tmap_slot slot;
	char byte;

	CHECK(read(wake[0], &byte, 1) == 1);
	slot = map(&handled, 0, 0);
	CHECK(slot != TMAP_FAILED);
	signal(SIGUSR1, (void (*)(int))next(slot, 2));
	kill(getppid(), SIGUSR1);
	kill(getppid(), SIGCONT);
	_exit(0);
}

static int stops(void *arg)
{
	static char stack[65536] __attribute__((aligned(16)));

	handled.signal = 0;
	CHECK(clone(maps_handler_for_parent, stack + sizeof(stack),
		    CLONE_VM | CLONE_SIGHAND | SIGCHLD, 0) > 0);
	/* raise() would block SIGUSR1 meanwhile. */
	kill(getpid(), SIGSTOP);
	_exit(handled.signal == SIGUSR1 ? 0 : 1);
}

/* A handler that was mapped while its thread was stopped is there after. */
static void test_handler_after_stop(void)
{
	static char stack[65536] __attribute__((aligned(16)));
	int status;
	pid_t pid;

	CHECK(pipe(wake) == 0);
	pid = clone(stops, stack + sizeof(stack), SIGCHLD, 0);
	CHECK(pid > 0);
	CHECK(waitpid(pid, &status, WUNTRACED) == pid && WIFSTOPPED(status));
	CHECK(write(wake[1], "", 1) == 1);
	CHECK(waitpid(pid, &status, 0) == pid && status == 0);
	close(wake[0]);
	close(wake[1]);
}

static double now(void)
{
	struct timespec time;

	clock_gettime(CLOCK_MONOTONIC, &time);
	return time.tv_sec + time.tv_nsec / 1e9;
}

static void *computes(void *arg)
{
	running++;
	while (!stop)
		;
	return 0;
}

static void *stops_later(void *arg)
{
	usleep(200000);
	stop = 1;
	return 0;
}

/* tmap() waits for a thread that computes, unless told not to. */
static void test_waits(int flags)
{
	static struct chunk_data data = { 6 };
	pthread_t threads[2];
	tmap_slot slot;
	double start;

	CHECK(!pthread_create(&threads[0], 0, computes, 0));
	while (!running)
		usleep(100);
	CHECK(!pthread_create(&threads[1], 0, stops_later, 0));
	start = now();
	slot = map(&data, 0, flags);
	CHECK(slot != TMAP_FAILED && call(slot) == 6);
	CHECK(flags & TMAP_NOWAIT ? !stop : stop);
	printf("tmap() took %.0f ms\n", (now() - start) * 1000);
	for (int i = 0; i < 2; i++)
		pthread_join(threads[i], 0);
	CHECK(tunmap(slot, SLOTS, 0) == 0);
	running = stop = 0;
}

static void *computes_for_a_while(void *arg)
{
	running++;
	for (volatile int i = 0; i < 300000000; i++)
		;
	return 0;
}

static void *exits(void *arg)
{
	usleep(50000);
	_exit(3);
}

static int maps_while_another_exits(void *arg)
{
	static struct chunk_data data;
	pthread_t threads[2];

	CHECK(!pthread_create(&threads[0], 0, computes_for_a_while, 0));
	while (!running)
		usleep(100);
	CHECK(!pthread_create(&threads[1], 0, exits, 0));
	map(&data, 0, 0);
	_exit(4);
}

/* tmap() stops waiting when the process ends. */
static void test_ends_while_waiting(void)
{
	int status = run_copy(maps_while_another_exits, 0);

	CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 3);
}

/* The time in units of 10 ms, to read without a system call. */
static atomic_int ticks;
/* The last value whose tmap() has returned. */
static atomic_int mapped;

static void pin(int cpu)
{
	cpu_set_t cpus;

	CPU_ZERO(&cpus);
	CPU_SET(cpu, &cpus);
	CHECK(sched_setaffinity(0, sizeof(cpus), &cpus) == 0);
}

static void *counts_ticks(void *arg)
{
	pin(0);
	running++;
	while (!stop) {
		usleep(10000);
		ticks++;
	}
	return 0;
}

/* Shares cpu 1 with another of these, and rarely makes a system call. */
static void *calls_and_computes(void *slot)
{
	pin(1);
	running++;
	while (!stop) {
		int end = ticks + 30;

		while (ticks < end && !stop) {
			int value = mapped;

			if (call((tmap_slot)slot) < value)
				test_fail("a thread called what was replaced");
		}
		getppid();
	}
	return 0;
}

/*
 * A thread that computes may lose its cpu to another, and its code still runs
 * until its next system call. tmap() waits for that one, too.
 */
static void test_waits_without_cpu(void)
{
	static struct chunk_data data[10];
	pthread_t threads[3];
	tmap_slot slot = map(&data[0], 0, 0);

	CHECK(slot != TMAP_FAILED);
	pin(0);
	CHECK(!pthread_create(&threads[0], 0, counts_ticks, 0));
	for (int i = 1; i < 3; i++)
		CHECK(!pthread_create(&threads[i], 0, calls_and_computes,
				      (void *)slot));
	while (running < 3)
		usleep(1000);
	for (int i = 1; i < 10; i++) {
		data[i].value = i;
		CHECK(map(&data[i], slot, TMAP_FIXED) == slot);
		mapped = i;
		/* Long enough for both to call it. */
		usleep(50000);
	}
	stop = 1;
	for (int i = 0; i < 3; i++)
		pthread_join(threads[i], 0);
	CHECK(tunmap(slot, SLOTS, 0) == 0);
	running = stop = 0;
}

int main(int argc, char **argv)
{
	static struct chunk_data data = { 8 };
	int fd = open(CHUNK, O_RDONLY | O_CLOEXEC);
	char *again[] = { argv[0], "again", 0, 0 }, number[12];
	tmap_slot slot;

	if (fd < 0)
		test_perror(CHUNK);
	chunk_size = read(fd, chunk, sizeof(chunk));
	close(fd);

	slot = map(&data, 0, 0);
	CHECK(slot != TMAP_FAILED && call(slot) == 8);
	if (argc > 2) {
		/* An exec starts with an empty table. */
		CHECK((uintptr_t)slot == strtoul(argv[2], 0, 0));
		test_pass();
	}
	CHECK(tunmap(slot, SLOTS, 0) == 0);

	test_maps();
	test_refuses();
	test_copies();
	test_threads();
	test_sleeping_thread();
	test_handler();
	test_handler_after_stop();
	test_waits(0);
	test_waits(TMAP_NOWAIT);
	test_ends_while_waiting();
	test_waits_without_cpu();

	CHECK(map(&data, 0, 0) == slot);
	snprintf(number, sizeof(number), "%lu", (unsigned long)slot);
	again[2] = number;
	execv(argv[0], again);
	test_perror("exec");
}
