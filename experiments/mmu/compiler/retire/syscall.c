#define _GNU_SOURCE
#include <time.h>
#include <stdint.h>
#include <unistd.h>
#include <sys/syscall.h>
#include <stdio.h>
static uint64_t now(void) {
 struct timespec t;
 if(clock_gettime(CLOCK_MONOTONIC,&t))return 0;
 return (uint64_t)t.tv_sec*1000000000+t.tv_nsec;
}
int main(void) {
 uint64_t elapsed[26];int pid=getpid();
 for(int i=0;i<26;i++){
  uint64_t t=now();
  for(unsigned j=0;j<50000;j++)if (syscall(SYS_getpid)!=pid)return 3;
  elapsed[i]=now()-t;
 }
 printf("SYSCALL");
 for(int i=6;i<26;i++)printf(" %llu",(unsigned long long)elapsed[i]);
 puts("");
}
