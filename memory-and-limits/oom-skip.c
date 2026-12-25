// Validation for linux#112: T (never killed) starts A, which starts victims and fills a ramfs
// without reaping them. Without MMF_OOM_SKIP the OOM killer waits for the first zombie for ever.
#include "test.h"
#include <fcntl.h>
#include <spawn.h>
#include <signal.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
extern char **environ;
static char block[1 << 20];
static void adj(const char *v) { int fd = open("/proc/self/oom_score_adj", O_WRONLY); if (fd < 0 || write(fd, v, strlen(v)) < 0) test_perror("oom_score_adj"); close(fd); }
static pid_t start(char *self, char *role) { char *av[] = { self, role, 0 }; pid_t p; errno = posix_spawn(&p, self, 0, 0, av, environ); if (errno) test_perror("spawn"); return p; }
int main(int argc, char **argv) {
	if (argc > 1 && !strcmp(argv[1], "victim")) { adj("1000"); for (;;) pause(); }
	if (argc > 1) {
		adj("500"); start("/init", "victim"); start("/init", "victim"); sleep(1);
		for (int i = 0;; i++) { char n[64]; snprintf(n, 64, "/tmp/r/%d", i); int fd = open(n, O_CREAT|O_WRONLY, 0600);
			for (int j = 0; j < 64; j++) if (write(fd, block, sizeof block) < 0) { printf("write: %s\n", strerror(errno)); fflush(stdout); _exit(3); } close(fd); }
	}
	mkdir("/tmp/r", 0755); mkdir("/proc", 0755); mount("proc", "/proc", "proc", 0, 0);
	if (mount("ramfs", "/tmp/r", "ramfs", 0, 0)) test_perror("mount");
	adj("-1000");
	time_t t0 = time(0); pid_t a = start("/init", "writer"); int st;
	for (;;) { pid_t r = waitpid(a, &st, WNOHANG); if (r == a) break; if (time(0) - t0 > 60) test_fail("the writer hangs: no further victim after 60 s"); usleep(100000); }
	printf("writer ended after %ld s, status %#x\n", (long)(time(0) - t0), st); fflush(stdout);
	umount2("/tmp/r", MNT_DETACH);
	test_pass();
}
