#include <setjmp.h>
#include <stdio.h>
static jmp_buf env;
static void drop(int *p) { printf("cleanup %d\n", *p); }
__attribute__((noinline)) void jump(void) { longjmp(env, 1); }
__attribute__((noinline)) void f(void) {
  __attribute__((cleanup(drop))) int x = 1;
  if (setjmp(env) == 0) jump();
  puts("still in scope");
}
int main(void) { f(); }
