#define _GNU_SOURCE
#include <sys/mman.h>
#include <fcntl.h>
int main(void){ (void)memfd_create("x",0); return 0; }
