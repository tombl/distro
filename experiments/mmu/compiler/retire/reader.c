#define _GNU_SOURCE
#include "test.h"
#include <pthread.h>
#include <stdatomic.h>
#include <time.h>
#include <stdint.h>

// Sleep-free intervals at the leaf. Repeating a short direct call twice
// in each frame does a large amount of work without executing a Wasm loop.
static volatile unsigned count;
static __attribute__((noinline)) void work0(void) { count++; }
#define LAYER(n,p) static __attribute__((noinline)) void work##n(void) { work##p(); work##p(); }
LAYER(1,0) LAYER(2,1) LAYER(3,2) LAYER(4,3) LAYER(5,4)
LAYER(6,5) LAYER(7,6) LAYER(8,7) LAYER(9,8) LAYER(10,9)
LAYER(11,10) LAYER(12,11) LAYER(13,12) LAYER(14,13)
LAYER(15,14) LAYER(16,15) LAYER(17,16) LAYER(18,17)

static _Atomic unsigned ready,stop,mode;
static _Atomic unsigned *window;
static void *writer(void *arg) {
  while (!atomic_load(&stop)) {
    atomic_store(window,0x55555555);
    unsigned m=atomic_load(&mode);
    atomic_fetch_add(&ready,1);
    if (m==1) work13();
    if (m==2) work17();
  }
  return NULL;
}

static uint64_t now(void) {
  struct timespec t;
  if(clock_gettime(CLOCK_MONOTONIC,&t)) test_perror("clock");
  return (uint64_t)t.tv_sec*1000000000+t.tv_nsec;
}

int main(void) {
  int fd=memfd_create("retire",0);
  size_t p=sysconf(_SC_PAGESIZE);
  const int rw=PROT_READ|PROT_WRITE;
  if(fd<0 || ftruncate(fd,p*2))test_perror("memfd");
  _Atomic unsigned *a=mmap(NULL,2*p,rw,MAP_SHARED,fd,0);
  window=mmap(NULL,p,rw,MAP_SHARED,fd,0);
  if(a==MAP_FAILED || window==MAP_FAILED) test_perror("alias");
  pthread_t tid;
  if(pthread_create(&tid,NULL,writer,NULL)) test_fail("pthread_create");
  static uint64_t times[3][72];
  unsigned total_verified=0, n[3]={0};
  for(int m=0;m<3;m++){
    atomic_store(&mode,m);
    for(int i=0;i<72;i++){
      const unsigned first=atomic_load(&ready);
      while (atomic_load(&ready)-first<2) sched_yield();
      unsigned page=(total_verified+1)&1;
      uint64_t start=now();
      if(mmap(window,p,rw,MAP_FIXED|MAP_SHARED,fd,page*p)!=window) test_perror("replace");
      times[m][i]=now()-start;
      _Atomic unsigned *old=a+(!page)*p/sizeof(*a);
      atomic_store(old,i+1);
      unsigned pos=atomic_load(&ready);
      while(atomic_load(&ready)-pos<2) sched_yield();
      if(atomic_load(old)!=(unsigned)i+1 || atomic_load(a+page*p/sizeof(*a))!=0x55555555)
        test_fail("retired translation");
      total_verified++;
      n[m]++;
      if (i>=3 && times[m][i]>100000000ULL) break;
    }
  }
  atomic_store(&stop,1);
  if(pthread_join(tid,NULL)) test_fail("pthread_join");
  for(int m=0;m<3;m++) {
    printf("RETIRE %d",m);
    for(int i=0;i<n[m];i++)printf(" %llu",(unsigned long long)times[m][i]);
    puts("");
  }
  printf("CHECKS %u\n", total_verified);
  test_pass();
}
