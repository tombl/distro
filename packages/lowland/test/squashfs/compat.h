// Included before every source of squashfs-tools.

#include <pthread.h>

// It names pthread_mutex_unlock() as a clean-up handler through a cast. The
// two types differ, and WebAssembly traps on a call through the wrong one.
static inline void unlock_mutex(void *mutex)
{
	pthread_mutex_unlock(mutex);
}

// Only options that run a command use it.
#define fork() (-1)
