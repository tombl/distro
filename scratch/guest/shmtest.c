// shmtest: POSIX shm and memfd shared by two processes through read and write. Each role is its own exec.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
int memfd_create(const char *, unsigned);
extern char **environ;
static int bad;
#define T(x, exp, err) do { errno = 0; long r_ = (x); int e_ = r_ < 0 ? errno : 0, ok_ = r_ == (exp) && e_ == (err); bad |= !ok_; \
  printf("%s [%s] %s: %ld %s\n", ok_ ? "ok  " : "FAIL", who, #x, r_, e_ ? strerror(e_) : ""); fflush(stdout); } while (0)
static int child(char *role, char *arg) { char *v[] = { "shmtest", role, arg, 0 }; pid_t p; int s;
  if (posix_spawn(&p, "/bin/shmtest", 0, 0, v, environ)) return -1; waitpid(p, &s, 0); return WIFEXITED(s) ? WEXITSTATUS(s) : 99; }
int main(int c, char **v) {
  char *who = c > 1 ? "child" : "parent", b[16]; struct stat s;
  if (c > 1) { int f = !strcmp(v[1], "shm") ? shm_open("/pair", O_RDWR, 0) : atoi(v[2]);
    T(f < 0 ? -1 : 0, 0, 0); if (f < 0) return 1; fstat(f, &s); T(s.st_size, 200000, 0);
    T(pread(f, b, 6, 199000), 6, 0); T(memcmp(b, "parent", 6), 0, 0); T(pwrite(f, "child!", 6, 5), 6, 0); return bad; }
  shm_unlink("/pair"); int f = shm_open("/pair", O_RDWR | O_CREAT | O_EXCL, 0600), e = errno;
  printf("shm_open: %s\n", f < 0 ? strerror(e) : "created"); fflush(stdout);
  if (f >= 0) { T(shm_open("/pair", O_RDWR | O_CREAT | O_EXCL, 0600), -1, EEXIST); T(ftruncate(f, 200000), 0, 0); T(pwrite(f, "parent", 6, 199000), 6, 0);
    T(child("shm", 0), 0, 0); T(pread(f, b, 6, 5), 6, 0); T(memcmp(b, "child!", 6), 0, 0);
    T(shm_unlink("/pair"), 0, 0); T(shm_open("/pair", O_RDWR, 0), -1, ENOENT); T(shm_unlink("/pair"), -1, ENOENT); T(pread(f, b, 6, 5), 6, 0); close(f); }
  else bad = 1;
  int m = memfd_create("pair", 0); printf("memfd_create: %s\n", m < 0 ? strerror(errno) : "created"); fflush(stdout);
  if (m >= 0) { char n[8]; sprintf(n, "%d", m); T(ftruncate(m, 200000), 0, 0); T(pwrite(m, "parent", 6, 199000), 6, 0); T(child("fd", n), 0, 0); T(pread(m, b, 6, 5), 6, 0); T(memcmp(b, "child!", 6), 0, 0); } else bad = 1;
  puts(bad ? "SHM FAIL" : "SHM PASS"); return bad; }
