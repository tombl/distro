// Same jump, no destructor at all: the noexcept boundary is also a cleanup.
#include <setjmp.h>
#include <stdio.h>
jmp_buf env;
__attribute__((noinline)) void jump() { longjmp(env, 1); }
__attribute__((noinline)) void f() noexcept {
  if (setjmp(env) == 0) jump();
  puts("returned to setjmp");
}
int main() { f(); }
