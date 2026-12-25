#define _GNU_SOURCE
#include <sys/mman.h>
#include <fcntl.h>
int main(void){ (void)mmap(0,1,0,0,0,0); return 0; }
