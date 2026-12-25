#include <dirent.h>
#include <fcntl.h>
#include <linux/input.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>
int main(void) {
  struct pollfd p[8]; char names[8][64]; int n = 0; char path[64];
  setvbuf(stdout, 0, _IOLBF, 0);
  for (int i = 0; i < 8; i++) {
    snprintf(path, 64, "/dev/input/event%d", i); int f = open(path, O_RDONLY); if (f < 0) break;
    ioctl(f, EVIOCGNAME(64), names[n]); unsigned long ev = 0; ioctl(f, EVIOCGBIT(0, sizeof ev), &ev);
    printf("%s: %s ev=%lx\n", path, names[n], ev); p[n].fd = f; p[n++].events = POLLIN;
  }
  puts("EVTEST READY");
  for (;;) { poll(p, n, -1); for (int i = 0; i < n; i++) if (p[i].revents) { struct input_event e[32]; int r = read(p[i].fd, e, sizeof e);
    for (int k = 0; k < r / (int)sizeof *e; k++) if (e[k].type) printf("%s: type %d code %d value %d\n", names[i], e[k].type, e[k].code, e[k].value); } }
}
