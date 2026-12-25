/* Types into the real program on a terminal and reads the file it saved. */
/* LIBS: -lm */
#define _GNU_SOURCE
#include <fcntl.h>
#include <poll.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <unistd.h>
static void drain(int m, int ms) { char b[4096]; struct pollfd p = {m, POLLIN}; int n; while (poll(&p, 1, ms) > 0 && (n = read(m, b, sizeof b)) > 0) if (getenv("SHOW")) write(1, b, n); }
int main(void) {
  setenv("TERM", "xterm", 1); int m = posix_openpt(O_RDWR | O_NOCTTY); grantpt(m); unlockpt(m); struct winsize w = {24, 80}; ioctl(m, TIOCSWINSZ, &w);
  posix_spawn_file_actions_t a; posix_spawn_file_actions_init(&a); for (int i = 0; i < 3; i++) posix_spawn_file_actions_addopen(&a, i, ptsname(m), O_RDWR, 0);
  char *v[] = {"nano", "-I", "f", 0}; extern char **environ; pid_t p; if (posix_spawnp(&p, "nano", &a, 0, v, environ)) return 2;
  drain(m, 5000); write(m, "hello", 5); drain(m, 300); write(m, "\017", 1); drain(m, 300); write(m, "\r", 1); drain(m, 500); write(m, "\030", 1); drain(m, 500);
  int s; waitpid(p, &s, 0); char b[64] = ""; FILE *f = fopen("f", "r"); if (!f) return 3; fgets(b, 64, f); return s || strcmp(b, "hello\n");
}
