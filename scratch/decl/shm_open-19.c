#define _GNU_SOURCE
#include <sys/mman.h>
#include <fcntl.h>
int main(void){ (void)shm_open("/x",0,0); return 0; }
