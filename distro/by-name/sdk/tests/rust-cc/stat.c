#include <stddef.h>
#include <sys/stat.h>

size_t mode_offset(void) {
  return offsetof(struct stat, st_mode);
}
