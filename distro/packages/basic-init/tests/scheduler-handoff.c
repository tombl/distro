#include "test.h"

#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <unistd.h>

#define WORKERS 4
#define YIELDS_PER_WORKER 5000

static pthread_barrier_t start;
static _Atomic unsigned int yields;

// Both barriers use the same two participants. The worker has entered
// userspace before growth and must see the new pages on its next syscall.
static pthread_barrier_t handoff;
static unsigned char *page;

static void meet(void) {
  int status = pthread_barrier_wait(&handoff);
  if (status && status != PTHREAD_BARRIER_SERIAL_THREAD)
    test_fail("handoff barrier");
}

static void *check_growth(void *unused) {
  int fd[2];
  (void)unused;
  if (pipe(fd))
    test_perror("pipe");
  meet();
  meet();
  if (write(fd[1], page, 4) != 4 || read(fd[0], page + 4, 4) != 4)
    test_perror("pipe through new memory");
  if (memcmp(page + 4, "grow", 4))
    test_fail("bad bytes in new memory");
  close(fd[0]);
  close(fd[1]);
  return NULL;
}

static void *worker(void *unused) {
  int status;

  (void)unused;
  status = pthread_barrier_wait(&start);
  if (status != 0 && status != PTHREAD_BARRIER_SERIAL_THREAD)
    test_fail("waiting at scheduler handoff barrier");

  for (int i = 0; i < YIELDS_PER_WORKER; i++) {
    atomic_fetch_add(&yields, 1);
    sched_yield();
  }
  return NULL;
}

int main(void) {
  pthread_t workers[WORKERS], child;

  if (pthread_barrier_init(&handoff, NULL, 2) ||
      pthread_create(&child, NULL, check_growth, NULL))
    test_fail("creating handoff worker");
  meet();
  size_t old_end = __builtin_wasm_memory_size(0) * 65536;
  // The last eight bytes of this allocation must be in a new page.
  unsigned char *allocation = malloc(old_end + 8);
  if (!allocation)
    test_perror("growing user memory");
  page = allocation + old_end;
  memcpy(page, "grow", 4);
  meet();
  if (pthread_join(child, NULL) || pthread_barrier_destroy(&handoff))
    test_fail("joining handoff worker");
  free(allocation);


  if (pthread_barrier_init(&start, NULL, WORKERS) != 0)
    test_fail("initializing scheduler handoff barrier");
  for (int i = 0; i < WORKERS; i++)
    if (pthread_create(&workers[i], NULL, worker, NULL) != 0)
      test_fail("creating scheduler handoff worker");
  for (int i = 0; i < WORKERS; i++)
    if (pthread_join(workers[i], NULL) != 0)
      test_fail("joining scheduler handoff worker");
  if (atomic_load(&yields) != WORKERS * YIELDS_PER_WORKER)
    test_fail("scheduler handoff worker stopped early");
  if (pthread_barrier_destroy(&start) != 0)
    test_fail("destroying scheduler handoff barrier");

  test_pass();
}
