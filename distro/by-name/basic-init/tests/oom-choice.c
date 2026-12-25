// Validation for linux#161: which process does the OOM killer choose when one program holds a lot of
// its own (host) memory and is idle, and another fills the kernel's memory with pipes?
// usage: init runs both start orders. Killing "small" frees the pipes; killing "big" frees nothing.
#define _GNU_SOURCE
#include "test.h"
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <sys/mount.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/sysinfo.h>
#include <sys/wait.h>
#include <time.h>
extern char **environ;
static char block[65536];
static void adj(const char *v) { int fd = open("/proc/self/oom_score_adj", O_WRONLY); if (fd < 0 || write(fd, v, strlen(v)) < 0) test_perror("oom_score_adj"); close(fd); }
static pid_t start(char *role) { char *av[] = { "/init", role, 0 }; pid_t p; errno = posix_spawn(&p, "/init", 0, 0, av, environ); if (errno) test_perror("spawn"); return p; }
static long num(pid_t p, const char *f, const char *key) { char n[64], b[4096]; snprintf(n, 64, "/proc/%d/%s", p, f); int fd = open(n, O_RDONLY); if (fd < 0) return -1; ssize_t r = read(fd, b, 4095); close(fd); if (r < 0) return -1; b[r] = 0; char *q = key ? strstr(b, key) : b; return q ? atol(q + (key ? strlen(key) : 0)) : -1; }
static long free_mb(void) { struct sysinfo i; sysinfo(&i); return (long)((unsigned long long)i.freeram * i.mem_unit >> 20); }
static void round_(const char *name, int big_first) {
	pid_t big, small; int st, sb = 0, ss = 0; char *who = "nobody";
	if (big_first) { big = start("big"); sleep(1); small = start("small"); }
	else { small = start("small"); sleep(1); big = start("big"); }
	sleep(1);
	printf("%s: big rss %ld kB score %ld, small rss %ld kB score %ld, free %ld MB\n", name, num(big, "status", "VmRSS:"), num(big, "oom_score", 0), num(small, "status", "VmRSS:"), num(small, "oom_score", 0), free_mb());
	kill(small, SIGUSR1);
	time_t t0 = time(0); int n = 0;
	for (;;) {
		pid_t r = waitpid(-1, &st, WNOHANG);
		if (r == big || r == small) { printf("%s: victim %d: %s, status %#x, free after %ld MB\n", name, ++n, r == big ? "BIG" : "small", st, (usleep(300000), free_mb())); if (n == 1) who = r == big ? "BIG (wrong)" : "small (right)"; if (r == big) sb = 1; else ss = 1; }
		if (ss) break;
		if (time(0) - t0 > 60) { printf("%s: no OOM kill in 60 s\n", name); break; }
		usleep(20000);
	}
	printf("RESULT %s: first victim %s; big survived: %s\n", name, who, sb ? "no" : "yes"); fflush(stdout);
	kill(big, SIGKILL); kill(small, SIGKILL); while (waitpid(-1, &st, 0) > 0) ; sleep(1);
}
static void go(int s) { (void)s; }
int main(int argc, char **argv) {
	if (argc > 1) adj("0");
	if (argc > 1 && !strcmp(argv[1], "big")) {
		int got = 0;
		while (got < 256 && __builtin_wasm_memory_grow(0, 16) != (size_t)-1) got++;
		printf("big: grew to %zu MB\n", __builtin_wasm_memory_size(0) / 16); fflush(stdout);
		for (;;) usleep(100000);
	}
	if (argc > 1) {
		struct rlimit l = { 1 << 17, 1 << 17 }; if (setrlimit(RLIMIT_NOFILE, &l)) perror("rlimit");
		signal(SIGUSR1, go); pause();
		for (;;) { int p[2]; if (pipe2(p, O_NONBLOCK)) { printf("small: pipe: %s\n", strerror(errno)); fflush(stdout); pause(); } while (write(p[1], block, sizeof block) > 0) ; }
	}
	mkdir("/proc", 0755); mount("proc", "/proc", "proc", 0, 0); adj("-1000");
	round_("big started first", 1); round_("small started first", 0);
	test_pass();
}
