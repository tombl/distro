// A 248 MB program execs a small one, 600 times. The kernel built from t3/vstale prints STALE for each wrong count.
#include "test.h"
#include <spawn.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/wait.h>
extern char **environ;
int main(int argc, char **argv)
{
	if (argc > 1 && !strcmp(argv[1], "small")) return 0;
	if (argc > 1) { __builtin_wasm_memory_grow(0, 240 * 16); char *a[] = { "/init", "small", 0 }; execv("/init", a); return 1; }
	for (int i = 0; i < 600; i++) { char *a[] = { "/init", "big", 0 }; pid_t p; int st; errno = posix_spawn(&p, "/init", 0, 0, a, environ); if (errno) test_perror("spawn"); if (waitpid(p, &st, 0) != p || st) test_fail("child"); }
	test_pass();
}
