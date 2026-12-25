#define _GNU_SOURCE
#include <sys/syscall.h>
#include <signal.h>
#include <stdint.h>
#include <unistd.h>
#include <stdlib.h>
#include <string.h>
#define KEEP __attribute__((noinline,used))

// One private queue per process in this single-threaded proof. During a new
// unwind, capture runs from inner to outer and may precede a still-live tail.
enum { DEPTH = 256, WORDS = 16 };
typedef struct { uint32_t site, words[WORDS]; } frame;
static frame captured[DEPTH], pending[DEPTH];
static uint32_t area[2];
static unsigned count, head = DEPTH;
KEEP uint32_t *record(void) { return area; }
KEEP frame *push(void)
{
	if (count >= head) __builtin_trap();
	return &captured[count++];
}
KEEP frame *pop(void)
{
	return head == DEPTH ? NULL : &pending[head++];
}
KEEP void child_restore(uint32_t *arg) { __builtin_trap(); }
KEEP int spawn(void)
{
	head -= count;
	memcpy(pending + head, captured, count * sizeof(frame));
	count = 0;
	return syscall(SYS_clone, child_restore, area, SIGCHLD, 0, 0, 0);
}
KEEP void child_done(int code) { exit(code); }
