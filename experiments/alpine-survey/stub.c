/* What a build finds if fork() and mmap() are declared, and always fail. Only
 * to see what lies beneath: a program that calls them still can't work. */
#define _GNU_SOURCE
#include <errno.h>
#include <stddef.h>
#include <sys/types.h>
#define FAIL(type, name, args, value) type name args { errno = ENOSYS; return value; }
FAIL(pid_t, fork, (void), -1)
FAIL(pid_t, _Fork, (void), -1)
FAIL(pid_t, vfork, (void), -1)
FAIL(int, daemon, (int a, int b), -1)
FAIL(void *, mmap, (void *a, size_t b, int c, int d, int e, off_t f), (void *)-1)
FAIL(int, munmap, (void *a, size_t b), -1)
FAIL(int, mprotect, (void *a, size_t b, int c), -1)
FAIL(int, msync, (void *a, size_t b, int c), -1)
FAIL(int, madvise, (void *a, size_t b, int c), -1)
FAIL(int, posix_madvise, (void *a, size_t b, int c), ENOSYS)
FAIL(void *, mremap, (void *a, size_t b, size_t c, int d, ...), (void *)-1)
FAIL(int, mlock, (const void *a, size_t b), -1)
FAIL(int, mlock2, (const void *a, size_t b, unsigned c), -1)
FAIL(int, munlock, (const void *a, size_t b), -1)
FAIL(int, mlockall, (int a), -1)
FAIL(int, munlockall, (void), -1)
FAIL(int, mincore, (void *a, size_t b, unsigned char *c), -1)
#include <termios.h>
#include <sys/ioctl.h>
FAIL(pid_t, forkpty, (int *a, char *b, const struct termios *c, const struct winsize *d), -1)
