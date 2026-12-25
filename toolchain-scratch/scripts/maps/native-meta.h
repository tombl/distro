#include <assert.h>
#include <stddef.h>
#include <stdint.h>
#include <unistd.h>
#define sbrk fake_sbrk
void *fake_sbrk(intptr_t);
static int depth;
#define LOCK(l) assert(!depth++)
#define UNLOCK(l) assert(!--depth)
