#include <cstdio>
#include <stdexcept>
#include <string>
#include <vector>
#include <unistd.h>
#include <sys/wait.h>
extern "C" {
#include "../lib/fork-wasm.h"
}
static int fails; static int live;
#define OK(c) do { if (!(c)) { fails++; printf("FAIL line %d\n", __LINE__); } } while (0)
struct Guard { std::string s; Guard(const char *x) : s(x) { live++; } ~Guard() { live--; } };
static int reap(pid_t p) { int s; return waitpid(p, &s, 0) == p && WIFEXITED(s) ? WEXITSTATUS(s) : 1000 + s; }
[[gnu::noinline]] int inner(int k) { Guard g("inner string long enough to allocate"); pid_t p = fork(); if (!p) throw std::runtime_error("child"); int r = reap(p); if (k) throw 7; return r; }
[[gnu::noinline]] int mid(int k) { Guard a("a"), b("b"); std::vector<int> v(10, k); int r = inner(k); return r + v[3]; }
struct Forker { int *out; ~Forker() { pid_t p = fork(); if (!p) _exit(live + 50); *out = reap(p); } };
int main() {
	setvbuf(stdout, 0, _IOLBF, 0);
	for (int k = 0; k < 2; k++) {
		try { int r = mid(k); OK(k == 0 && r == 42); }
		catch (std::exception &e) { OK(live == 0 && std::string(e.what()) == "child"); _exit(live == 0 ? 42 : 1); }
		catch (int x) { OK(k == 1 && x == 7); }
		OK(live == 0);
	}
	puts("throw through resumed frames");
	try { throw 5; } catch (int x) { pid_t p = fork(); if (!p) _exit(x + 1); OK(reap(p) == 6); OK(x == 5); } puts("fork in catch");
	int got = 0; { Forker f{&got}; } OK(got == 50); puts("fork in destructor");
	got = 0; try { Forker f{&got}; throw 3; } catch (int x) { OK(x == 3); } OK(got == 50); puts("fork in destructor while unwinding");
	puts(fails ? "CXX FAILED" : "CXX PASS"); return !!fails;
}
