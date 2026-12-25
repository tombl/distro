#define _GNU_SOURCE
#include <sys/mman.h>
#include <unistd.h>
int memfd_create(const char *, unsigned);
int main(void){int f=memfd_create("x",0);ftruncate(f,4096);char*p=mmap(0,4096,PROT_READ|PROT_WRITE,MAP_SHARED,f,0);p[0]=1;return 0;}
