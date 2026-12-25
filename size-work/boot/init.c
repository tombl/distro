#include <fcntl.h>
#include <sys/reboot.h>
#include <unistd.h>
int main(void) { write(1, "BOOT-READY\n", 11); for (;;) pause(); }
