#define _GNU_SOURCE
#include <sys/mman.h>
#include <fcntl.h>
int main(void){ (void)munmap(0,1); return 0; }
