#define _XOPEN_SOURCE 700
#include <sys/mman.h>
#include <fcntl.h>
int main(void){return shm_open("/x",O_RDWR,0)+shm_unlink("/x");}
