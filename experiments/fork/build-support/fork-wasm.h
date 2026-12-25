#include <sys/types.h>
pid_t fork(void); pid_t _Fork(void); pid_t vfork(void); int daemon(int, int);
__attribute__((import_module("lowland"), import_name("fork"))) long __lowland_fork(long nr, long flags);
