#include <sys/mman.h>
#include <fcntl.h>
#include <unistd.h>
int main(void){int f=shm_open("/x",O_CREAT|O_RDWR,0600);ftruncate(f,4096);char*p=mmap(0,4096,PROT_READ|PROT_WRITE,MAP_SHARED,f,0);p[0]=1;return 0;}
