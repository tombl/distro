#include <setjmp.h>
#include <stdio.h>

struct S {
  ~S() { puts("destroyed"); }
};

jmp_buf env;

__attribute__((noinline)) void jump() { longjmp(env, 1); }

__attribute__((noinline)) void f() {
  S s;
  if (setjmp(env) == 0)
    jump();
  puts("s is still in scope");
}

int main() { f(); }
