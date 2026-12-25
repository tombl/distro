#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <spawn.h>
static char bss[1 << 20];
extern char **environ;
int main(int argc, char **argv)
{
	if (argc > 2) {
		volatile char *v = bss;
		size_t bad = 0, first = 0, plain = 0;
		for (size_t i = 0; i < sizeof(bss); i++) if (v[i]) { if (!bad++) first = i; }
		for (size_t i = 0; i < sizeof(bss); i++) if (bss[i]) { plain = i + 1; break; }
		printf("volatile: %zu nonzero, first %zu value %#x; plain loop: %s %zu\n", bad, first, bad ? v[first] : 0, plain ? "nonzero at" : "all zero", plain);
		return 0;
	}
	memset(bss, 0x5a, sizeof(bss));
	char *args[] = { "/tmp/p", "x", "y", NULL };
	pid_t pid; int st;
	posix_spawn(&pid, "/tmp/p", NULL, NULL, args, environ);
	waitpid(pid, &st, 0);
	memset(bss, 0, sizeof(bss));
	return bss[argc] + 0;
}
