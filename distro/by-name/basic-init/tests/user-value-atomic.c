/*
 * The kernel reads and writes an aligned 32-bit value in user memory in one
 * access, so a thread that uses the value meanwhile sees the old one or the
 * new one. libc relies on it: a thread exits holding the thread list lock,
 * the kernel releases the lock by clearing it, and a thread that saw it half
 * cleared could take what is left for its own ID.
 *
 * A misaligned value isn't one access, but it still arrives.
 */
#include "test.h"

#include <linux/futex.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <sys/epoll.h>
#include <sys/ioctl.h>
#include <time.h>

#define THREADS 1000
#define WRITES 5000000
#define READS 5000000

/* More than one byte differs from zero, so a mix with zero shows. */
#define READ_VALUE 0x01010101
#define WRITE_VALUE 0x0101

/* libc's own lock. It has no public name, but the test links libc statically. */
extern volatile int __thread_list_lock;

static _Atomic int stop;
static _Atomic int word;
static _Atomic int round_number;
static _Atomic int exiting_tid;
static int main_tid;

/* Lets the kernel in now and then: it cannot interrupt a loop in a program. */
static void spin(void)
{
	static _Thread_local unsigned int count;

	if (++count % 100000 == 0)
		sched_yield();
}

static void start(pthread_t *thread, void *(*run)(void *))
{
	if (pthread_create(thread, NULL, run, NULL) != 0)
		test_fail("pthread_create failed");
}

static int finish(pthread_t thread)
{
	void *result;

	stop = 1;
	if (pthread_join(thread, &result) != 0)
		test_fail("pthread_join failed");
	stop = 0;
	return (int)(long)result;
}

static void *exiting_thread(void *unused)
{
	(void)unused;
	exiting_tid = syscall(SYS_gettid);
	return NULL;
}

static void *watch_thread_list_lock(void *unused)
{
	long torn = 0;

	(void)unused;
	while (!stop) {
		int round = round_number;
		int value = __atomic_load_n(&__thread_list_lock, __ATOMIC_SEQ_CST);
		int tid = exiting_tid;

		/* In one round, only two threads can hold the lock. */
		if (round == round_number && value != 0 && value != main_tid &&
		    value != tid)
			torn++;
		spin();
	}
	return (void *)torn;
}

static int torn_by_thread_exits(void)
{
	pthread_t watcher, thread;

	start(&watcher, watch_thread_list_lock);
	for (int i = 0; i < THREADS; i++) {
		round_number++;
		start(&thread, exiting_thread);
		if (pthread_join(thread, NULL) != 0)
			test_fail("pthread_join failed");
	}
	round_number++;
	return finish(watcher);
}

static void *watch_word(void *unused)
{
	long torn = 0;

	(void)unused;
	while (!stop) {
		int value = word;

		if (value != 0 && value != WRITE_VALUE)
			torn++;
		spin();
	}
	return (void *)torn;
}

static int torn_by_writes(void)
{
	static char bytes[WRITE_VALUE];
	pthread_t watcher;
	int empty[2], full[2];

	if (pipe(empty) == -1 || pipe(full) == -1)
		test_perror("pipe");
	if (write(full[1], bytes, sizeof(bytes)) != sizeof(bytes))
		test_perror("write");
	start(&watcher, watch_word);
	for (int i = 0; i < WRITES; i++)
		if (ioctl(i % 2 ? full[0] : empty[0], FIONREAD, &word) == -1)
			test_perror("FIONREAD");
	return finish(watcher);
}

static void *change_word(void *unused)
{
	(void)unused;
	while (!stop) {
		word = READ_VALUE;
		word = 0;
		spin();
	}
	return NULL;
}

static int torn_by_reads(void)
{
	/* What is left of READ_VALUE when some of its bytes read as zero. */
	static const int mixes[] = { 0x00000001, 0x00000101, 0x00010101,
				     0x01000000, 0x01010000, 0x01010100 };
	static const struct timespec now;
	pthread_t changer;
	int torn = 0;

	word = 0;
	start(&changer, change_word);
	for (int i = 0; i < READS; i++) {
		/* Waits only if the kernel reads this value from the word. */
		if (syscall(SYS_futex, &word, FUTEX_WAIT_PRIVATE,
			    mixes[i % 6], &now) != -1)
			test_fail("a futex wait nobody wakes returned");
		if (errno == ETIMEDOUT)
			torn++;
		else if (errno != EAGAIN)
			test_perror("futex wait");
	}
	finish(changer);
	return torn;
}

/* epoll_wait() writes a value of 4 bytes and one of 8. */
static void check_every_alignment(void)
{
	const struct epoll_event want = { .events = EPOLLIN,
					  .data.u64 = 0x0123456789abcdef };
	struct epoll_event add = want, got;
	char buffer[sizeof(got) + 8] __attribute__((aligned(8)));
	int fds[2], epoll = epoll_create1(0);

	if (epoll == -1 || pipe(fds) == -1 || write(fds[1], "x", 1) != 1 ||
	    epoll_ctl(epoll, EPOLL_CTL_ADD, fds[0], &add) == -1)
		test_perror("epoll");
	for (int offset = 0; offset < 8; offset++) {
		memset(buffer, 0, sizeof(buffer));
		if (epoll_wait(epoll, (void *)(buffer + offset), 1, 0) != 1)
			test_perror("epoll_wait");
		memcpy(&got, buffer + offset, sizeof(got));
		if (got.events != want.events || got.data.u64 != want.data.u64)
			test_fail("epoll_wait wrote a wrong value");
	}
}

static void check_outside_memory(void)
{
	static const struct timespec now;
	int *outside = (int *)(uintptr_t)(__builtin_wasm_memory_size(0) * 65536);
	int fds[2];

	if (pipe(fds) == -1)
		test_perror("pipe");
	if (ioctl(fds[0], FIONREAD, outside) != -1 || errno != EFAULT)
		test_fail("a write outside memory didn't fail with EFAULT");
	if (syscall(SYS_futex, outside, FUTEX_WAIT_PRIVATE, 0, &now) != -1 ||
	    errno != EFAULT)
		test_fail("a read outside memory didn't fail with EFAULT");
}

int main(void)
{
	int exits, writes, reads;

	check_every_alignment();
	check_outside_memory();
	main_tid = syscall(SYS_gettid);
	exits = torn_by_thread_exits();
	writes = torn_by_writes();
	reads = torn_by_reads();
	printf("torn values: %d in %d thread exits, %d in %d writes, %d in %d reads\n",
	       exits, THREADS, writes, WRITES, reads, READS);
	if (exits || writes || reads)
		test_fail("the kernel tore a value in user memory");
	test_pass();
}
