/* The same below a frame that calls sigsetjmp, which the compiler lowers differently. */
#define USE_SJLJ
#include "signal-syscall-return.c"
