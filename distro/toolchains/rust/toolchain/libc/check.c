#define _GNU_SOURCE
#include <stddef.h>
#include <time.h>
#include <sched.h>
#include <sys/time.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <sys/ipc.h>
#include <sys/syscall.h>
#define check(e) _Static_assert((e), #e)
check(sizeof(long) == 4);
check(sizeof(time_t) == 8);
check(sizeof(suseconds_t) == 8);
check(sizeof(struct timespec) == 16);
check(_Alignof(struct timespec) == 8);
check(offsetof(struct timespec, tv_nsec) == 8);
check(sizeof(struct timeval) == 16);
check(offsetof(struct timeval, tv_usec) == 8);
check(sizeof(struct stat) == 128);
check(offsetof(struct stat, st_atim) == 72);
check(offsetof(struct stat, st_mtim) == 88);
check(offsetof(struct stat, st_ctim) == 104);
check(sizeof(struct sched_param) == 48);
check(SYS_clock_gettime64 == 403 && SYS_futex_time64 == 422);
check(SO_RCVTIMEO == 66 && SO_SNDTIMEO == 67 && SO_TIMESTAMP == 63);
check(IPC_STAT == 2);
