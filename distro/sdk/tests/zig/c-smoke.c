#include <setjmp.h>
#include <stddef.h>
#include <sys/stat.h>
#include <sys/time.h>

#if !defined(__linux__) || !defined(__wasm32__)
#error "Zig's C sources must use the Wasm Linux target"
#endif

static void jump(jmp_buf buf) {
  longjmp(buf, 23);
}

int zig_c_smoke(size_t size, size_t mode, size_t offset, size_t ns,
                size_t timeval_size) {
  if (size != sizeof(struct stat) || mode != offsetof(struct stat, st_mode) ||
      offset != offsetof(struct stat, st_size) ||
      ns != offsetof(struct timespec, tv_nsec) ||
      timeval_size != sizeof(struct timeval))
    return -1;

  jmp_buf buf;
  int value = setjmp(buf);
  if (value == 0)
    jump(buf);
  return value;
}
