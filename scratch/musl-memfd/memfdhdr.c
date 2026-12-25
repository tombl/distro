// memfd_create() as <sys/mman.h> declares it: create, resize, read, write, every seal, and sharing with another program
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#if MFD_CLOEXEC != 1 || MFD_ALLOW_SEALING != 2 || MFD_HUGETLB != 4
#error wrong MFD_ flags
#endif
#ifndef F_SEAL_FUTURE_WRITE
#define F_SEAL_FUTURE_WRITE 0x10
#endif
#ifndef F_SEAL_EXEC
#define F_SEAL_EXEC 0x20
#endif
extern char **environ;
static int bad, checks; static char *who = "parent";
static void want(const char *what, long got, long exp, int err) { int e = got < 0 ? errno : 0, ok = got == exp && e == err;
  bad |= !ok; checks++; printf("%s [%s] %s: %ld %s\n", ok ? "ok  " : "FAIL", who, what, got, e ? strerror(e) : ""); fflush(stdout); }
#define W(x, exp, err) do { errno = 0; want(#x, (x), exp, err); } while (0)
static int sealed(int seal) { int f = memfd_create("s", MFD_CLOEXEC | MFD_ALLOW_SEALING); W(ftruncate(f, 1000), 0, 0); W(fcntl(f, F_ADD_SEALS, seal), 0, 0); W(fcntl(f, F_GET_SEALS), seal, 0); return f; }
static int recv_fd(int s) { char c, b[CMSG_SPACE(sizeof(int))]; struct iovec v = { &c, 1 }; struct msghdr m = { .msg_iov = &v, .msg_iovlen = 1, .msg_control = b, .msg_controllen = sizeof b };
  if (recvmsg(s, &m, 0) != 1 || !CMSG_FIRSTHDR(&m)) return -1; int f; memcpy(&f, CMSG_DATA(CMSG_FIRSTHDR(&m)), sizeof f); return f; }
static int send_fd(int s, int f) { char c = 0, b[CMSG_SPACE(sizeof(int))] = { 0 }; struct iovec v = { &c, 1 }; struct msghdr m = { .msg_iov = &v, .msg_iovlen = 1, .msg_control = b, .msg_controllen = sizeof b };
  struct cmsghdr *h = CMSG_FIRSTHDR(&m); h->cmsg_level = SOL_SOCKET; h->cmsg_type = SCM_RIGHTS; h->cmsg_len = CMSG_LEN(sizeof f); memcpy(CMSG_DATA(h), &f, sizeof f); return sendmsg(s, &m, 0); }
int main(int c, char **v) {
  char b[16] = "0123456789abcdef", r[16]; struct stat s;
  if (c > 1) { who = v[1]; int f = atoi(v[2]); if (!strcmp(who, "socket")) f = recv_fd(f); W(f < 0 ? -1 : 0, 0, 0); fstat(f, &s); W(s.st_size, 200000, 0);
    W(pread(f, r, 6, 199000), 6, 0); W(memcmp(r, "parent", 6), 0, 0); W(pwrite(f, "child!", 6, 5), 6, 0); W(ftruncate(f, 10), -1, EPERM); return bad; }
  int f = memfd_create("t", MFD_CLOEXEC); W(f < 0 ? -1 : 0, 0, 0); if (f < 0) { puts("MEMFDHDR FAIL"); return 1; }
  W(fcntl(f, F_GETFD), FD_CLOEXEC, 0); W(ftruncate(f, 200000), 0, 0); W(pwrite(f, b, 16, 199990), 16, 0); fstat(f, &s); W(s.st_size, 200006, 0);
  W(pread(f, r, 16, 199990), 16, 0); W(memcmp(b, r, 16), 0, 0); W(ftruncate(f, 100), 0, 0); W(pread(f, r, 16, 92), 8, 0);
  W(fcntl(f, F_ADD_SEALS, F_SEAL_SHRINK), -1, EPERM); close(f);
  f = sealed(F_SEAL_SHRINK); W(ftruncate(f, 999), -1, EPERM); W(ftruncate(f, 1001), 0, 0); W(pwrite(f, b, 16, 0), 16, 0); close(f);
  f = sealed(F_SEAL_GROW); W(ftruncate(f, 1001), -1, EPERM); W(pwrite(f, b, 16, 985), -1, EPERM); W(pwrite(f, b, 16, 984), 16, 0); W(ftruncate(f, 999), 0, 0); close(f);
  f = sealed(F_SEAL_WRITE); W(pwrite(f, b, 1, 0), -1, EPERM); W(pread(f, r, 16, 0), 16, 0); close(f);
  f = sealed(F_SEAL_FUTURE_WRITE); W(pwrite(f, b, 1, 0), -1, EPERM); W(pread(f, r, 16, 0), 16, 0); close(f);
  f = sealed(F_SEAL_SEAL); W(fcntl(f, F_ADD_SEALS, F_SEAL_WRITE), -1, EPERM); W(pwrite(f, b, 1, 0), 1, 0); close(f);
  f = memfd_create("x", MFD_ALLOW_SEALING); fchmod(f, 0600); W(fcntl(f, F_ADD_SEALS, F_SEAL_EXEC), 0, 0); W(fchmod(f, 0700), -1, EPERM); W(fchmod(f, 0400), 0, 0); close(f);
  for (int i = 0; i < 2; i++) { int p[2], st = 0; pid_t pid; char n[12]; socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, p);
    f = memfd_create("pair", MFD_ALLOW_SEALING | (i ? MFD_CLOEXEC : 0)); W(ftruncate(f, 200000), 0, 0); W(pwrite(f, "parent", 6, 199000), 6, 0); W(fcntl(f, F_ADD_SEALS, F_SEAL_SHRINK), 0, 0);
    if (i) { fcntl(p[1], F_SETFD, 0); W(send_fd(p[0], f), 1, 0); } sprintf(n, "%d", i ? p[1] : f);
    char *a[] = { v[0], i ? "socket" : "inherit", n, 0 }; W(posix_spawn(&pid, "/bin/memfdhdr", 0, 0, a, environ), 0, 0); waitpid(pid, &st, 0); W(WIFEXITED(st) ? WEXITSTATUS(st) : 99, 0, 0);
    W(pread(f, r, 6, 5), 6, 0); W(memcmp(r, "child!", 6), 0, 0); close(f); close(p[0]); close(p[1]); }
  printf("%d parent checks\n", checks); puts(bad ? "MEMFDHDR FAIL" : "MEMFDHDR PASS"); return bad; }
