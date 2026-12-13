/* Darwin's off_t is already 64 bits. */
#include <fcntl.h>
#include <unistd.h>

#ifndef O_LARGEFILE
#define O_LARGEFILE 0
#endif

/* Select gen_init_cpio's read/write fallback on hosts without copy_file_range. */
#define copy_file_range(...) (-1)
