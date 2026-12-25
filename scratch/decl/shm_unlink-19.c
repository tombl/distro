#define _GNU_SOURCE
#include <sys/mman.h>
#include <fcntl.h>
int main(void){ (void)shm_unlink("/x"); return 0; }
