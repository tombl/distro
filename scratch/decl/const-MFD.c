#define _GNU_SOURCE
#include <sys/mman.h>
int a=MFD_CLOEXEC;
int main(void){return a;}
