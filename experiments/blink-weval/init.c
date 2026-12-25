// PID 1: mounts the host's folder at /host, then runs /host/run line by line and times each command.
// A line is: LABEL TAB REPEAT TAB arg TAB arg ... ; "=NAME=VALUE" args go to the environment.
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/reboot.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
int main(void) {
  static char line[8192];
  mkdir("/dev", 0755), mkdir("/proc", 0755), mkdir("/tmp", 0755), mkdir("/host", 0755);
  mount("dev", "/dev", "devtmpfs", 0, 0); mount("proc", "/proc", "proc", 0, 0); mount("tmp", "/tmp", "tmpfs", 0, 0);
  int fd = open("/dev/console", O_RDWR);
  if (fd >= 0) { dup2(fd, 0), dup2(fd, 1), dup2(fd, 2); }
  setvbuf(stdout, 0, _IOLBF, 0);
  if (mount("host", "/host", "virtiofs", 0, 0)) perror("virtiofs");
  FILE *f = fopen("/host/run", "r");
  if (!f) perror("/host/run");
  while (f && fgets(line, sizeof line, f)) {
    line[strcspn(line, "\n")] = 0;
    char *label = strtok(line, "\t"), *rep = strtok(0, "\t"), *argv[64], *envp[64], *a; int n = 0, e = 0;
    if (!label || !rep) continue;
    envp[e++] = "PATH=/bin:/usr/bin:/sbin"; envp[e++] = "HOME=/tmp";
    while ((a = strtok(0, "\t"))) if (*a == '=') envp[e++] = a + 1; else argv[n++] = a;
    argv[n] = envp[e] = 0;
    for (int i = 0; i < atoi(rep); ++i) {
      pid_t pid; int st = -1; struct rusage ru = {0};
      double t = now();
      if ((errno = posix_spawn(&pid, argv[0], 0, 0, argv, envp))) { perror(argv[0]); break; }
      wait4(pid, &st, 0, &ru);
      printf("@@ %s %.1f ms, status %x\n", label, now() - t, st);
    }
  }
  sync(); reboot(RB_POWER_OFF);
}
