// Cost of sampling user memory: null syscall, pipe ping-pong between two processes, 300 program starts.
// Also prints what others see of an idle program that grew to 64 MB and went to sleep.
#include "test.h"
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
extern char **environ;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
static pid_t start(char *role, posix_spawn_file_actions_t *a) { char *av[] = { "/init", role, 0 }; pid_t p; errno = posix_spawn(&p, "/init", a, 0, av, environ); if (errno) test_perror("spawn"); return p; }
static long rss(pid_t p) { char n[64], b[4096]; snprintf(n, 64, "/proc/%d/status", p); int fd = open(n, O_RDONLY); ssize_t r = read(fd, b, 4095); close(fd); if (r < 0) return -1; b[r] = 0; char *q = strstr(b, "VmRSS:"); return q ? atol(q + 6) : -1; }
int main(int argc, char **argv)
{
	char c = 0; int st;
	if (argc > 1 && !strcmp(argv[1], "exit")) return 0;
	if (argc > 1 && !strcmp(argv[1], "echo")) { while (read(0, &c, 1) == 1) if (write(1, &c, 1) != 1) break; return 0; }
	if (argc > 1 && !strcmp(argv[1], "idle")) { __builtin_wasm_memory_grow(0, 1024); for (;;) pause(); }
	mkdir("/proc", 0755); mount("proc", "/proc", "proc", 0, 0);
	pid_t idle = start("idle", 0); usleep(300000);
	printf("BENCH idle_rss_kb %ld\n", rss(idle)); kill(idle, SIGKILL); waitpid(idle, &st, 0);
	for (int i = 0; i < 200000; i++) syscall(SYS_getppid);
	double best = 1e18;
	for (int r = 0; r < 7; r++) { double a = now(); for (int i = 0; i < 200000; i++) syscall(SYS_getppid); a = (now() - a) / 200000; if (a < best) best = a; }
	printf("BENCH null_ns %.0f\n", best);
	int in[2], out[2]; if (pipe2(in, O_CLOEXEC) || pipe2(out, O_CLOEXEC)) test_perror("pipe");
	posix_spawn_file_actions_t a; posix_spawn_file_actions_init(&a); posix_spawn_file_actions_adddup2(&a, in[0], 0); posix_spawn_file_actions_adddup2(&a, out[1], 1);
	pid_t e = start("echo", &a);
	best = 1e18;
	for (int r = 0; r < 7; r++) { double t = now(); for (int i = 0; i < 5000; i++) { write(in[1], &c, 1); read(out[0], &c, 1); } t = (now() - t) / 5000; if (t < best) best = t; }
	printf("BENCH pingpong_us %.2f\n", best / 1000); close(in[1]); close(in[0]); kill(e, SIGKILL); waitpid(e, &st, 0);
	double t = now(); for (int i = 0; i < 300; i++) { pid_t p = start("exit", 0); waitpid(p, &st, 0); }
	printf("BENCH spawn300_ms %.0f\n", (now() - t) / 1e6);
	test_pass();
}
