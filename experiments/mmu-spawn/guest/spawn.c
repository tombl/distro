// Guest half of the runtime comparison. The same source is built static
// against musl for x86_64 (native), wasm32 (Lowland) and aarch64 (the
// emulated-userspace runtime), and timed inside the system under test with
// CLOCK_MONOTONIC so host-side plumbing is never in the measurement.
//
//   ubench micro REPS              syscall/process microbenchmarks
//   ubench macro REPS NAME...      whole commands, posix_spawn through reap
//   ubench boot                    prints "UBENCH init" and exits
//
// Paths come from the environment so each arm can place things where its
// system keeps them: UB_DIR (fixtures, default /ub), UB_BB (busybox),
// UB_SQLITE, UB_PYTHON. Every command writes stdout to $UB_DIR/out; its
// FNV-1a hash is printed so the harness can check the arms agree.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#ifdef __wasm__
#define fork_() (errno = ENOSYS, -1)
#define vfork_() (errno = ENOSYS, -1)
#endif

extern char **environ;

static void fail(const char *where)
{
	fprintf(stderr, "UBENCH error %s: %s\n", where, strerror(errno));
	fflush(stderr);
	exit(1);
}

static uint64_t now(void)
{
	struct timespec t;
	if (clock_gettime(CLOCK_MONOTONIC, &t))
		fail("clock_gettime");
	return (uint64_t)t.tv_sec * 1000000000 + t.tv_nsec;
}

static const char *env(const char *name, const char *def)
{
	const char *v = getenv(name);
	return v && *v ? v : def;
}

static char dir[256], outpath[300];

static char *path(const char *name)
{
	static char buf[8][320];
	static int n;
	char *p = buf[n++ & 7];
	snprintf(p, 320, "%s/%s", dir, name);
	return p;
}

/* ---------------------------------------------------------------- micro */

static void micro(int reps)
{
	static char buf[64];
	const char *nop = path("nop");
	char *nop_argv[] = { (char *)nop, 0 };
	const char *bb = env("UB_BB", "/bin/busybox");
	char *true_argv[] = { (char *)bb, "true", 0 };
	int zero = open("/dev/zero", O_RDONLY);
	if (zero < 0)
		fail("/dev/zero");
	int p[2];
	if (pipe(p))
		fail("pipe");
#ifdef __wasm__
	/* NOMMU Lowland exposes neither fork nor vfork; posix_spawn is its
	   process-creation path (CLONE_VM + exec). */
	int have_fork = 0, have_vfork = 0;
#else
	int have_fork = 1, have_vfork = 1;
#define fork_() fork()
#define vfork_() vfork()
#endif
	for (int r = 0; r < reps; r++) {
		uint64_t t;
		const int N = 100000;

		t = now();
		for (int i = 0; i < N; i++)
			getppid();
		printf("MICRO %d getppid %.1f\n", r, (now() - t) / (double)N);

		t = now();
		for (int i = 0; i < N; i++)
			if (read(zero, buf, 64) != 64)
				fail("read");
		printf("MICRO %d read64 %.1f\n", r, (now() - t) / (double)N);

		t = now();
		for (int i = 0; i < N; i++)
			if (write(p[1], buf, 64) != 64 || read(p[0], buf, 64) != 64)
				fail("pipe io");
		printf("MICRO %d pipe64 %.1f\n", r, (now() - t) / (double)N);

		const int F = 200;
		if (have_fork) {
			t = now();
			for (int i = 0; i < F; i++) {
				pid_t c = fork_();
				if (c < 0) {
					have_fork = 0;
					printf("MICRO %d fork NA errno=%d\n", r, errno);
					break;
				}
				if (!c)
					_exit(0);
				if (waitpid(c, 0, 0) != c)
					fail("waitpid fork");
			}
			if (have_fork)
				printf("MICRO %d fork %.1f\n", r, (now() - t) / (double)F);
		}

		if (!have_fork)
			printf("MICRO %d fork NA\n", r);
		if (!have_vfork)
			printf("MICRO %d vfork NA\n", r);
		else {
		t = now();
		for (int i = 0; i < F; i++) {
			pid_t c = vfork_();
			if (c < 0)
				fail("vfork");
			if (!c)
				_exit(0);
			if (waitpid(c, 0, 0) != c)
				fail("waitpid vfork");
		}
		printf("MICRO %d vfork %.1f\n", r, (now() - t) / (double)F);
		}

		const int S = 50;
		t = now();
		for (int i = 0; i < S; i++) {
			pid_t c;
			int st;
			if ((errno = posix_spawn(&c, nop, 0, 0, nop_argv, environ)))
				fail("spawn nop");
			if (waitpid(c, &st, 0) != c || st)
				fail("wait nop");
		}
		printf("MICRO %d spawn_nop %.1f\n", r, (now() - t) / (double)S);

		t = now();
		for (int i = 0; i < S; i++) {
			pid_t c;
			int st;
			if ((errno = posix_spawn(&c, bb, 0, 0, true_argv, environ)))
				fail("spawn true");
			if (waitpid(c, &st, 0) != c || st)
				fail("wait true");
		}
		printf("MICRO %d spawn_bbtrue %.1f\n", r, (now() - t) / (double)S);
		fflush(stdout);
	}
}

/* ---------------------------------------------------------------- macro */

struct command {
	const char *name;
	const char *argv[8]; /* "@BB" "@SQ" "@PY" "@D/x" expand */
	/* Compile suite: run in cwd; setup and post are untimed "sh -c" lines
	   (post decides ok/FAIL). */
	const char *cwd, *setup, *post;
};

#define SH "@BB", "sh", "-c"
static const struct command commands[] = {
	/* Aligned with the MMU work's fixed set (64 MiB log, 1 MiB sort input). */
	{ "true", { "@BB", "true" } },
	{ "grep", { "@BB", "grep", "-Fc", "GET /search", "@D/log" } },
	{ "wc", { "@BB", "wc", "-l", "@D/log" } },
	{ "sort", { "@BB", "sort", "@D/shuffled" } },
	{ "gunzip", { "@BB", "gunzip", "-c", "@D/shuffled.gz" } },
	{ "pipe", { SH, "@BB grep -F entry @D/shuffled | @BB wc -l" } },
	/* The comparison runtime's published workloads, verbatim shapes. */
	{ "ashloop", { SH, "i=0; while [ $i -lt 30000 ]; do i=$((i+1)); done" } },
	{ "seqsort", { SH, "@BB seq 100000 | @BB sort -r" } },
	{ "seqgzip", { SH, "@BB seq 250000 | @BB gzip | @BB gunzip" } },
	/* A real 8 MiB text corpus. */
	{ "gzip8", { "@BB", "gzip", "-c", "@D/corpus" } },
	{ "gunzip8", { "@BB", "gunzip", "-c", "@D/corpus.gz" } },
	{ "sha256", { "@BB", "sha256sum", "@D/corpus" } },
	{ "cksum", { "@BB", "cksum", "@D/corpus" } },
	/* Many short execs: 200 spawns of a tiny static binary from ash, and a
	   configure-style script of busybox utilities. */
	{ "exec200", { SH, "i=0; while [ $i -lt 200 ]; do @D/nop; i=$((i+1)); done" } },
	{ "configure", { "@BB", "sh", "@D/configure.sh", "@BB", "@D" } },
	{ "sqlite", { "@SQ", "-batch", ":memory:", ".read @D/bench.sql" } },
	{ "pystart", { "@PY", "-c", "pass" } },
	{ "pyscript", { "@PY", "@D/bench.py" } },
	/* ripgrep on the same 64 MiB log, the MMU work's argv. */
	{ "rgfixed", { "@RG", "-j1", "-c", "--no-mmap", "-F", "GET /search", "@D/log" } },
	{ "rgregex", { "@RG", "-j1", "-c", "--no-mmap", "-e", "GET /s[a-z]+ HTTP/1[.]1", "@D/log" } },
	/* Joint compile suite (shared with the MMU work; inputs in
	   /var/tmp/lowland-compile-suite, staged at /bench in the guest). */
#define FRESH "cd $UB_BENCH && chmod -R u+w zlib 2>/dev/null; rm -rf zlib zlib-1.3.1 && tar xzf zlib.tar.gz && mv zlib-1.3.1 zlib && chmod -R u+w zlib"
#define CONF "cd $UB_BENCH/zlib && CC=clang AR=llvm-ar RANLIB=llvm-ranlib ./configure --static >/dev/null"
	{ "c1", { "clang", "-O2", "-c", "hello.c", "-o", "hello.o" }, "@B", "rm -f $UB_BENCH/hello.o", "test -s $UB_BENCH/hello.o" },
	{ "c2", { "clang", "-O2", "-c", "sqlite3.i", "-o", "sqlite3.o" }, "@B", "rm -f $UB_BENCH/sqlite3.o", "test -s $UB_BENCH/sqlite3.o" },
	{ "c2b", { "clang", "-O2", "-c", "sqlite3.c", "-o", "sqlite3.o" }, "@B", "rm -f $UB_BENCH/sqlite3.o", "test -s $UB_BENCH/sqlite3.o" },
	{ "z1", { "@BB", "env", "CC=clang", "AR=llvm-ar", "RANLIB=llvm-ranlib", "./configure", "--static" }, "@B/zlib", FRESH, "test -s $UB_BENCH/zlib/Makefile" },
	{ "z2j1", { "make", "-j1" }, "@B/zlib", FRESH " && " CONF, "test -s $UB_BENCH/zlib/libz.a && test -s $UB_BENCH/zlib/example" },
	{ "z2j4", { "make", "-j4" }, "@B/zlib", FRESH " && " CONF, "test -s $UB_BENCH/zlib/libz.a && test -s $UB_BENCH/zlib/example" },
	{ "z2j8", { "make", "-j8" }, "@B/zlib", FRESH " && " CONF, "test -s $UB_BENCH/zlib/libz.a && test -s $UB_BENCH/zlib/example" },
	{ "l1", { "clang", "-o", "example", "example.o", "libz.a" }, "@B/zlib", FRESH " && " CONF " && make -j4 >/dev/null && rm -f example", "cd $UB_BENCH/zlib && ./example >/dev/null" },
	{ 0 }
};

static char *expand(const char *s)
{
	static char tmp[4096];
	char *o = tmp;
	const char *bb = env("UB_BB", "/bin/busybox");
	const char *sq = env("UB_SQLITE", "/usr/bin/sqlite3");
	const char *py = env("UB_PYTHON", "/usr/bin/python3");
	const char *rg = env("UB_RG", "/usr/bin/rg");
	while (*s && o < tmp + sizeof tmp - 300) {
		if (!strncmp(s, "@BB", 3)) {
			o += sprintf(o, "%s", bb);
			s += 3;
		} else if (!strncmp(s, "@SQ", 3)) {
			o += sprintf(o, "%s", sq);
			s += 3;
		} else if (!strncmp(s, "@RG", 3)) {
			o += sprintf(o, "%s", rg);
			s += 3;
		} else if (!strncmp(s, "@PY", 3)) {
			o += sprintf(o, "%s", py);
			s += 3;
		} else if (!strncmp(s, "@D", 2)) {
			/* main() chdirs to UB_DIR so outputs that echo a file
			   name are byte-identical across arms. */
			*o++ = '.';
			s += 2;
		} else
			*o++ = *s++;
	}
	*o = 0;
	return strdup(tmp);
}

static uint64_t hash_out(long *size)
{
	static unsigned char b[65536];
	uint64_t h = 1469598103934665603ULL;
	int fd = open(outpath, O_RDONLY);
	if (fd < 0)
		fail("open out");
	ssize_t n;
	*size = 0;
	while ((n = read(fd, b, sizeof b)) > 0) {
		for (ssize_t i = 0; i < n; i++)
			h = (h ^ b[i]) * 1099511628211ULL;
		*size += n;
	}
	close(fd);
	return h;
}

static long processes(void)
{
	static char b[1 << 18];
	int fd = open("/proc/stat", O_RDONLY);
	if (fd < 0)
		return -1;
	ssize_t n = 0, r;
	while (n < (ssize_t)sizeof b - 1 && (r = read(fd, b + n, sizeof b - 1 - n)) > 0)
		n += r;
	close(fd);
	if (n <= 0)
		return -1;
	b[n] = 0;
	char *p = strstr(b, "\nprocesses ");
	return p ? atol(p + 11) : -1;
}

static int shell(const char *line)
{
	char *av[] = { (char *)env("UB_BB", "/bin/busybox"), "sh", "-c", (char *)line, 0 };
	pid_t pid;
	int st;
	if ((errno = posix_spawn(&pid, av[0], 0, 0, av, environ)))
		fail("setup spawn");
	if (waitpid(pid, &st, 0) != pid)
		fail("setup wait");
	return st;
}

static void macro(int reps, int argc, char **argv)
{
	posix_spawn_file_actions_t fa;
	if ((errno = posix_spawn_file_actions_init(&fa)) ||
	    (errno = posix_spawn_file_actions_addopen(&fa, 1, outpath,
						      O_WRONLY | O_TRUNC | O_CREAT, 0600)))
		fail("file actions");
	for (int r = 0; r < reps; r++) {
		/* Rotate the start so no command always runs first. */
		for (int j = 0; j < argc; j++) {
			const char *name = argv[(r + j) % argc];
			const struct command *c = commands;
			while (c->name && strcmp(c->name, name))
				c++;
			if (!c->name) {
				fprintf(stderr, "UBENCH error unknown command %s\n", name);
				exit(1);
			}
			char *av[8] = { 0 };
			for (int k = 0; c->argv[k]; k++)
				av[k] = expand(c->argv[k]);
			pid_t pid;
			int st;
			if (c->setup && shell(c->setup)) {
				fprintf(stderr, "UBENCH error setup %s\n", name);
				exit(1);
			}
			if (c->cwd) {
				char cwd[400];
				snprintf(cwd, sizeof cwd, "%s%s", env("UB_BENCH", "/bench"), c->cwd + 2);
				if (chdir(cwd))
					fail("chdir cwd");
			}
			long p0 = processes();
			uint64_t t = now();
			if ((errno = posix_spawnp(&pid, av[0], &fa, 0, av, environ)))
				fail(name);
			if (waitpid(pid, &st, 0) != pid)
				fail("waitpid");
			uint64_t el = now() - t;
			long forks = processes() - p0;
			if (c->cwd && chdir(dir))
				fail("chdir back");
			if (!st && c->post && shell(c->post))
				st = 1;
			long size;
			uint64_t h = hash_out(&size);
			printf("MACRO %d %s %llu %s %016llx %ld %ld\n", r, name,
			       (unsigned long long)el, st ? "FAIL" : "ok",
			       (unsigned long long)h, size, forks);
			fflush(stdout);
			for (int k = 0; av[k]; k++)
				free(av[k]);
		}
	}
}


/* ------------------------------------------------------- spawn (per call) */
#include <sched.h>
static const char *sp_path; static char *sp_argv[4];
static int child_exit(void *a) { return 0; }
static int child_exec(void *a) { execve(sp_path, sp_argv, environ); _exit(127); }
static volatile char *volatile ballast;
static char stk[65536] __attribute__((aligned(16)));
static void spawnmode(int reps, int argc, char **argv)
{
	const int warm = atoi(env("UB_WARM", "15")), n = atoi(env("UB_N", "40"));
	static uint64_t all[2000], ret[2000];
	const char *suffix = "";
	for (int r = 0; r < reps; r++)
	for (int j = 0; j < argc; j++) {
		const char *name = argv[j];
		if (!strncmp(name, "ballast", 7)) { /* cumulative: ballast8 ballast8 = 16 MiB */
			static size_t total; static char sfx[16][12]; static int k;
			size_t mib = atoi(name + 7);
			ballast = malloc(mib << 20); if (!ballast) fail("ballast");
			for (size_t i = 0; i < mib << 20; i += 512) ballast[i] = i >> 9 | 1;
			total += mib; suffix = sfx[k++]; sprintf(sfx[k - 1], "+%dM", (int)total);
			printf("MICRO 1 memory_mib%s %u\n", suffix, (unsigned)(__builtin_wasm_memory_size(0) / 16) * 1000000);
			continue;
		}
		int bb = strstr(name, "bbtrue") != 0;
		sp_path = bb ? env("UB_BB", "/bin/busybox") : path("nop");
		sp_argv[0] = (char *)sp_path; sp_argv[1] = bb ? "true" : 0; sp_argv[2] = 0;
		int kind = !strncmp(name, "spawn_", 6) ? 0 : !strcmp(name, "cvm_exit") ? 1 :
			   !strcmp(name, "fork_exit") ? 2 : !strncmp(name, "fork_", 5) ? 3 : -1;
		if (kind < 0) fail(name);
		for (int i = 0; i < warm + n; i++) {
			pid_t c; int st;
			uint64_t t = now();
			if (kind == 0) { if ((errno = posix_spawn(&c, sp_path, 0, 0, sp_argv, environ))) fail("spawn"); }
			else c = clone(kind == 3 ? child_exec : child_exit, stk + sizeof stk,
				       (kind == 1 ? CLONE_VM | CLONE_VFORK : 0) | SIGCHLD, 0);
			if (c < 0) fail("clone");
			uint64_t t1 = now();
			if (waitpid(c, &st, 0) != c || st) fail("wait");
			uint64_t t2 = now();
			if (i >= warm) all[i - warm] = t2 - t, ret[i - warm] = t1 - t;
		}
		/* rep 1 = warm for summarize.mjs; values in ns */
		for (int i = 0; i < n; i++)
			printf("MICRO 1 %s%s %llu\nMICRO 1 %s%s.ret %llu\n", name, suffix, (unsigned long long)all[i], name, suffix, (unsigned long long)ret[i]);
		fflush(stdout);
	}
}

int main(int argc, char **argv)
{
	setenv("UB_BENCH", env("UB_BENCH", "/bench"), 0);
	snprintf(dir, sizeof dir, "%s", env("UB_DIR", "/ub"));
	snprintf(outpath, sizeof outpath, "%s/out", dir);
	if (chdir(dir))
		fail("chdir UB_DIR");
	if (argc >= 2 && !strcmp(argv[1], "boot")) {
		puts("UBENCH init");
		fflush(stdout);
		return 0;
	}
	if (argc < 3)
		return 2;
	int reps = atoi(argv[2]);
	if (!strcmp(argv[1], "micro"))
		micro(reps);
	else if (!strcmp(argv[1], "spawn"))
		spawnmode(reps, argc - 3, argv + 3);
	else if (!strcmp(argv[1], "macro"))
		macro(reps, argc - 3, argv + 3);
	else
		return 2;
	puts("UBENCH done");
	fflush(stdout);
	return 0;
}
