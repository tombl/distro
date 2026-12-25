// The longjmp crosses a separate noexcept function that owns nothing.
#include <setjmp.h>
#include <stdio.h>
static jmp_buf env;
__attribute__((noinline)) static void jump() { longjmp(env, 1); }
__attribute__((noinline)) static void mid() noexcept { jump(); puts(""); }
int main() { if (setjmp(env) == 0) mid(); else puts("returned to setjmp"); }
