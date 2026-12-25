#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <setjmp.h>
#include <signal.h>
#include <stdint.h>
#include <sys/wait.h>
#include "../lib/fork-wasm.h"
#define N __attribute__((noinline))
static int fails;
#define OK(c, ...) do { if (!(c)) { fails++; printf("FAIL %s:%d ", __func__, __LINE__); printf(__VA_ARGS__); puts(""); } } while (0)
static int reap(pid_t p) { int s = -1; OK(waitpid(p, &s, 0) == p, "waitpid %d errno %d", p, errno); return WIFEXITED(s) ? WEXITSTATUS(s) : 1000 + s; }
volatile int sink;

N static int basic(int x) { int y = x * 3; pid_t p = fork(); if (!p) _exit(y + 1); OK(p > 0, "fork %d errno %d", p, errno); return reap(p) - y; }

// loop, switch, every scalar type, address-taken and register locals
N static double mixed(int n, int64_t big, float f, double d) {
	double acc = d; char buf[64]; int64_t s = big;
	for (int i = 0; i < n; i++) {
		snprintf(buf, sizeof buf, "it%d", i);
		switch (i % 3) {
		case 0: { pid_t p = fork(); if (!p) _exit((s == big + (int64_t)i * 7000000000LL && atoi(buf + 2) == i) ? i + 10 : 99); int r = reap(p); OK(r == i + 10, "i=%d r=%d", i, r); break; }
		case 1: acc += f; break;
		default: acc *= 1.5; if (i > 100) return 0;
		}
		s += 7000000000LL;
	}
	OK(s == big + (int64_t)n * 7000000000LL, "i64"); return acc;
}
static double mixed_ref(int n, float f, double d) { for (int i = 0; i < n; i++) { if (i % 3 == 1) d += f; else if (i % 3 == 2) d *= 1.5; } return d; }

// fork deep in a call tree, through function pointers, with pending operands
typedef int (*fn)(int);
static fn table[2];
N static int leaf(int d) { pid_t p = fork(); if (p < 0) return -1; return p ? reap(p) : 0; }
N static int down(int d) { if (!d) return leaf(d); int v = sink + d; return v * 2 + table[d & 1](d - 1) + v; }
N static int down2(int d) { return 1 + down(d); }

// both processes keep running through the same frames
N static int tree(int depth) { if (!depth) return 1; pid_t p = fork(); if (!p) { int r = tree(depth - 1); fflush(stdout); _exit(r); } int mine = tree(depth - 1); return mine + reap(p); }

static jmp_buf jb;
N static void jumper(int how) { if (how) longjmp(jb, how); }
N static int sj(void) {
	volatile int stage = 0; int r = setjmp(jb);
	if (r == 0) { pid_t p = fork(); stage = 1; if (!p) { jumper(5); _exit(1); } int c = reap(p); OK(c == 47, "child longjmp %d", c); jumper(9); return -1; }
	if (r == 5) _exit(stage == 1 ? 47 : 2);
	return r == 9 && stage == 1;
}
N static int fork_then_throw(void) { pid_t p = fork(); if (!p) longjmp(jb, 3); int c = reap(p); OK(c == 33, "%d", c); longjmp(jb, 4); }
N static int middle(void) { char pad[100]; memset(pad, 1, sizeof pad); int r = fork_then_throw(); return r + pad[3]; }
N static int sj_outer(void) { int r = setjmp(jb); if (!r) { middle(); return 0; } if (r == 3) _exit(33); return r == 4; }

static int atf; static void pre(void) { atf = atf * 10 + 1; } static void par(void) { atf = atf * 10 + 2; } static void chi(void) { atf = atf * 10 + 3; }
static void usr1(int s) { sink = s; }
int main(int argc, char **argv) {
	setvbuf(stdout, 0, _IOLBF, 0);
	if (argc > 1 && !strcmp(argv[1], "exec")) { printf("exec'd %s\n", argv[2]); return 21; }
	char canary[32]; strcpy(canary, "canary"); table[0] = down; table[1] = down2;
	OK(basic(4) == 1, "basic"); puts("basic");
	double m = mixed(13, 1LL << 40, 0.25f, 3.5), mr = mixed_ref(13, 0.25f, 3.5); OK(m == mr, "%f %f", m, mr); puts("mixed");
	OK(sj() == 1, "setjmp"); puts("setjmp"); OK(sj_outer() == 1, "setjmp outer"); puts("setjmp across frames");
	int t = tree(4); OK(t == 16, "tree %d", t); puts("tree");
	pthread_atfork_test: ;
	extern int pthread_atfork(void (*)(void), void (*)(void), void (*)(void)); pthread_atfork(pre, par, chi);
	signal(SIGUSR1, usr1); pid_t p = fork(); if (!p) { raise(SIGUSR1); _exit(atf == 13 && sink == SIGUSR1 ? 5 : 6); } int r = reap(p); OK(r == 5 && atf == 12, "atfork %d %d", r, atf); puts("atfork");
	p = vfork(); if (!p) { execl("/guest", "guest", "exec", "hi", (char *)0); _exit(1); } r = reap(p); OK(r == 21, "exec %d", r); puts("exec");
	FILE *f = popen("echo popened", "r"); char b[32] = ""; if (f) { fgets(b, 32, f); pclose(f); } OK(!strcmp(b, "popened\n"), "popen %s", b);
	for (int i = 0; i < 200; i++) { p = fork(); if (!p) _exit(i & 127); r = reap(p); OK(r == (i & 127), "loop %d %d", i, r); } puts("200 forks");
	sink = 1; pid_t me = getpid(); int a = down(9); OK(!strcmp(canary, "canary"), "canary");
	if (getpid() != me) { printf("child of deep fork: a=%d\n", a); return (a & 0xffff) == 0 ? 0 : (a & 63); }
	printf("parent of deep fork: a=%d\n", a);
	printf(fails ? "TORTURE FAILED %d\n" : "TORTURE PASS\n", fails); return !!fails;
}
