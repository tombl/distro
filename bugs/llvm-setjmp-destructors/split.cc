// Workaround: the function that calls setjmp owns nothing with a destructor.
#include <setjmp.h>
#include <stdio.h>
struct S { ~S() { puts("destroyed"); } };
static jmp_buf env;
__attribute__((noinline)) static void jump() { longjmp(env, 1); }
static bool guarded() { if (setjmp(env)) return false; jump(); return true; }
void f() { S s; bool ok = guarded(); puts(ok ? "ok" : "s is still in scope"); }
int main() { f(); }
