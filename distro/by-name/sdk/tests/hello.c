#include <setjmp.h>
#include <stdio.h>

int main(void) {
  jmp_buf env;
  if (setjmp(env) == 0)
    longjmp(env, 1);
  puts("hello from C");
  return 0;
}
