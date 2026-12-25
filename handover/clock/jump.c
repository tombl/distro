#define _GNU_SOURCE
#include <dlfcn.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>
/* The wall clock is an hour ahead while /tmp/slept exists; the monotonic one is untouched. */
static long off(void) { return access("/tmp/slept", F_OK) == 0 ? 3600 : 0; }
int clock_gettime(clockid_t c, struct timespec *t) {
  static int (*real)(clockid_t, struct timespec *); if (!real) real = dlsym(RTLD_NEXT, "clock_gettime");
  int r = real(c, t); if (!r && (c == CLOCK_REALTIME || c == CLOCK_REALTIME_COARSE)) t->tv_sec += off(); return r; }
int gettimeofday(struct timeval *restrict t, void *restrict z) {
  static int (*real)(struct timeval *, void *); if (!real) real = dlsym(RTLD_NEXT, "gettimeofday");
  int r = real(t, z); if (!r && t) t->tv_sec += off(); return r; }
time_t time(time_t *p) { struct timespec t; clock_gettime(CLOCK_REALTIME, &t); if (p) *p = t.tv_sec; return t.tv_sec; }
#include <pthread.h>
/* Deadlines come from the shifted clock, and the C library compares them with the real one. */
int pthread_cond_timedwait(pthread_cond_t *restrict c, pthread_mutex_t *restrict m, const struct timespec *restrict t) {
  static int (*real)(pthread_cond_t *, pthread_mutex_t *, const struct timespec *); if (!real) real = dlvsym(RTLD_NEXT, "pthread_cond_timedwait", "GLIBC_2.3.2");
  struct timespec u = *t; u.tv_sec -= off(); return real(c, m, &u); }
