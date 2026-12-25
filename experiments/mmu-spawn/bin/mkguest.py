# Adds a "spawn" mode to the shared ubench.c: every latency is printed on its own.
import sys
p = sys.argv[1]; s = open(p + '/ubench.c').read()
code = r'''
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

int main('''
assert s.count('int main(') == 1
s = s.replace('int main(', code, 1)
s = s.replace('	else if (!strcmp(argv[1], "macro"))', '	else if (!strcmp(argv[1], "spawn"))\n		spawnmode(reps, argc - 3, argv + 3);\n	else if (!strcmp(argv[1], "macro"))', 1)
open(p + '/spawn.c', 'w').write(s)
