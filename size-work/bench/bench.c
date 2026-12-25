// Prints "bench <name> <value> <unit>". Modes: all, then memory figures.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
extern char **environ;
static void die(const char *w) { printf("bench error %s %s\n", w, strerror(errno)); fflush(stdout); _exit(1); }
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
static char buf[1 << 20];
static int cmp(const void *a, const void *b) { double x = *(double *)a, y = *(double *)b; return (x > y) - (x < y); }
#define MEDIAN(name, unit, scale, rounds, ...) do { double v_[rounds]; \
	for (int r_ = 0; r_ < rounds; r_++) { double t_ = now(); __VA_ARGS__; v_[r_] = (now() - t_) * (scale); } \
	qsort(v_, rounds, sizeof(double), cmp); printf("bench %s %.3f %s\n", name, v_[rounds / 2], unit); fflush(stdout); } while (0)
static size_t chunk, total;
static int wfd;
static void *writer(void *a) { for (size_t n = 0; n < total; n += chunk) if (write(wfd, buf, chunk) != (ssize_t)chunk) die("pipe write"); close(wfd); return a; }
static void pipe_bulk(size_t c, size_t t) {
	int p[2]; pthread_t th; static char rb[1 << 16]; size_t got = 0; ssize_t n;
	if (pipe(p)) die("pipe"); chunk = c; total = t; wfd = p[1];
	if (pthread_create(&th, NULL, writer, NULL)) die("thread");
	while ((n = read(p[0], rb, sizeof rb)) > 0) got += n;
	if (got != t) die("pipe short");
	pthread_join(th, NULL); close(p[0]);
}
static long meminfo(const char *k) { char l[128]; long v = -1; FILE *f = fopen("/proc/meminfo", "r"); if (!f) die("meminfo");
	while (fgets(l, sizeof l, f)) if (!strncmp(l, k, strlen(k))) { v = strtol(l + strlen(k), NULL, 10); break; } fclose(f); return v; }
static void used(const char *name) { usleep(300000); printf("bench %s %.1f MB\n", name, (meminfo("MemTotal:") - meminfo("MemFree:")) / 1024.0); fflush(stdout); }
int main(int argc, char **argv) {
	if (argc > 1 && !strcmp(argv[1], "true")) return 0;
	if (argc > 1 && !strcmp(argv[1], "sleep")) { sleep(1000); return 0; }
	mkdir("/tmp", 0777); mkdir("/proc", 0755);
	mount("proc", "/proc", "proc", 0, 0);
	if (mount("tmpfs", "/tmp", "tmpfs", 0, 0)) die("mount tmpfs");
	printf("bench total %.1f MB\n", meminfo("MemTotal:") / 1024.0);
	used("idle_used");
	int fd = open("/tmp/s", O_RDWR | O_CREAT, 0644), p[2]; char c[64];
	if (fd < 0 || write(fd, buf, 64) != 64 || pipe(p)) die("setup");
	for (int i = 0; i < 300000; i++) syscall(SYS_getppid);
	MEDIAN("getppid", "ns", 1e9 / 1e6, 9, for (int i = 0; i < 1000000; i++) syscall(SYS_getppid));
	MEDIAN("read64", "ns", 1e9 / 3e5, 9, for (int i = 0; i < 300000; i++) if (pread(fd, c, 64, 0) != 64) die("read"));
	MEDIAN("pipe64", "ns", 1e9 / 2e5, 9, for (int i = 0; i < 200000; i++) if (write(p[1], c, 64) != 64 || read(p[0], c, 64) != 64) die("pipe"));
	MEDIAN("spawn", "ms", 1e3 / 20, 7, for (int i = 0; i < 20; i++) { pid_t pid; int st; char *av[] = { argv[0], "true", NULL }; if (posix_spawn(&pid, "/proc/self/exe", NULL, NULL, av, environ)) die("spawn"); waitpid(pid, &st, 0); });
	MEDIAN("pipe_64k_2G", "s", 1, 3, pipe_bulk(65536, 2ul << 30));
	MEDIAN("pipe_4k_512M", "s", 1, 3, pipe_bulk(4096, 512ul << 20));
	memset(buf, 'x', sizeof buf);
	MEDIAN("tmpfs_write_256M", "s", 1, 5, { int f = open("/tmp/big", O_RDWR | O_CREAT | O_TRUNC, 0644); for (int i = 0; i < 256; i++) if (write(f, buf, 1 << 20) != 1 << 20) die("tmpfs"); close(f); });
	MEDIAN("cached_read_256M", "s", 1, 5, { int f = open("/tmp/big", O_RDONLY); while (read(f, buf, sizeof buf) > 0); close(f); });
	unlink("/tmp/big"); used("before_files");
	MEDIAN("files_20000_2k", "s", 1, 1, for (int i = 0; i < 20000; i++) { char n[32]; if (i % 500 == 0) { sprintf(n, "/tmp/d%d", i / 500); mkdir(n, 0755); } sprintf(n, "/tmp/d%d/%d", i / 500, i); int f = open(n, O_WRONLY | O_CREAT, 0644); if (f < 0 || write(f, buf, 2048) != 2048) die("file"); close(f); });
	used("files_used");
	pid_t ch[50];
	for (int i = 0; i < 50; i++) { char *av[] = { argv[0], "sleep", NULL }; if (posix_spawn(&ch[i], "/proc/self/exe", NULL, NULL, av, environ)) die("sleepers"); }
	used("plus_50_procs");
	for (int i = 0; i < 50; i++) { kill(ch[i], 9); waitpid(ch[i], NULL, 0); }
	printf("bench done 1 -\n"); fflush(NULL); _exit(0);
}
