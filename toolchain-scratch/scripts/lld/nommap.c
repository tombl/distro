#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <sys/mman.h>
void *mmap64(void *a, size_t n, int prot, int flags, int fd, off_t o) {
  void *(*real)(void *, size_t, int, int, int, off_t) = dlsym(RTLD_NEXT, "mmap64");
  if ((flags & MAP_SHARED) && (prot & PROT_WRITE) && fd >= 0) { errno = ENODEV; return MAP_FAILED; }
  return real(a, n, prot, flags, fd, o);
}
void *mmap(void *a, size_t n, int prot, int flags, int fd, off_t o) { return mmap64(a, n, prot, flags, fd, o); }
