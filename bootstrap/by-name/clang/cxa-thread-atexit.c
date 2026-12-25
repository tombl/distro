// musl has no __cxa_thread_atexit_impl, and libc++abi built for this target
// references it unconditionally from __cxa_thread_atexit. lld has
// thread_local objects with destructors, so supply it here: destructors are
// kept on a per-thread list and run by a pthread key destructor when the
// thread exits. As with musl's own TLS, the main thread's list is not run
// at exit().
#include <pthread.h>
#include <stdlib.h>

struct dtor {
  void (*fn)(void *);
  void *obj;
  struct dtor *next;
};

static pthread_key_t key;
static pthread_once_t once = PTHREAD_ONCE_INIT;

static void run(void *head) {
  struct dtor *d = head;
  while (d) {
    struct dtor *next = d->next;
    d->fn(d->obj);
    free(d);
    d = next;
  }
}

static void init(void) { pthread_key_create(&key, run); }

int __cxa_thread_atexit_impl(void (*fn)(void *), void *obj, void *dso) {
  (void)dso;
  pthread_once(&once, init);
  struct dtor *d = malloc(sizeof *d);
  if (!d)
    return -1;
  d->fn = fn;
  d->obj = obj;
  d->next = pthread_getspecific(key);
  return pthread_setspecific(key, d);
}
