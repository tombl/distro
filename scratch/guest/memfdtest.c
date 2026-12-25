// memfd_create() and seals without an MMU: prints one line per check, then MEMFD PASS or MEMFD FAIL
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include <linux/memfd.h>
#ifndef F_SEAL_FUTURE_WRITE
#define F_SEAL_FUTURE_WRITE 0x10
#endif
int memfd_create(const char *, unsigned);
static int bad;
static void want(const char *what, long got, long exp, int err) {
  int e = got < 0 ? errno : 0, ok = got == exp && e == err;
  bad |= !ok; printf("%s %s: %ld %s\n", ok ? "ok  " : "FAIL", what, got, e ? strerror(e) : ""); }
#define W(x, exp, err) do { errno = 0; want(#x, (x), exp, err); } while (0)
int main(void) {
  char b[16] = "0123456789abcdef", r[16]; struct stat s;
  int f = memfd_create("t", MFD_CLOEXEC | MFD_ALLOW_SEALING);
  want("memfd_create", f < 0 ? -1 : 0, 0, 0);
  if (f < 0) { puts("MEMFD FAIL"); return 1; }
  W(fcntl(f, F_GET_SEALS), 0, 0); W(ftruncate(f, 200000), 0, 0); W(pread(f, r, 16, 199990), 10, 0);
  W(pwrite(f, b, 16, 199990), 16, 0); fstat(f, &s); W(s.st_size, 200006, 0);
  W(pread(f, r, 16, 199990), 16, 0); W(memcmp(b, r, 16), 0, 0);
  W(ftruncate(f, 100), 0, 0); W(pread(f, r, 16, 92), 8, 0);
  W(fcntl(f, F_ADD_SEALS, F_SEAL_SHRINK), 0, 0); W(ftruncate(f, 99), -1, EPERM); W(ftruncate(f, 100), 0, 0); W(ftruncate(f, 101), 0, 0);
  W(fcntl(f, F_ADD_SEALS, F_SEAL_GROW), 0, 0); W(ftruncate(f, 102), -1, EPERM); W(pwrite(f, b, 16, 85), 16, 0); W(pwrite(f, b, 16, 86), -1, EPERM);
  W(fallocate(f, 0, 0, 5000), -1, EPERM);
  W(fcntl(f, F_ADD_SEALS, F_SEAL_WRITE), 0, 0); W(pwrite(f, b, 1, 0), -1, EPERM); W(pread(f, r, 16, 85), 16, 0);
  W(fcntl(f, F_GET_SEALS), F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_WRITE, 0);
  W(fcntl(f, F_ADD_SEALS, F_SEAL_SEAL), 0, 0); W(fcntl(f, F_ADD_SEALS, F_SEAL_FUTURE_WRITE), -1, EPERM); close(f);
  f = memfd_create("n", MFD_CLOEXEC); W(fcntl(f, F_GET_SEALS), F_SEAL_SEAL, 0); W(fcntl(f, F_ADD_SEALS, F_SEAL_SHRINK), -1, EPERM); close(f);
  f = open("/tmp/x", O_RDWR | O_CREAT, 0600); W(fcntl(f, F_ADD_SEALS, F_SEAL_SHRINK), -1, EPERM); W(write(f, b, 16), 16, 0); W(ftruncate(f, 0), 0, 0); close(f);
  puts(bad ? "MEMFD FAIL" : "MEMFD PASS"); return bad; }
