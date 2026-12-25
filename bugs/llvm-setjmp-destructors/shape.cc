// Cases for the proposed lowering. Defined cases must match native.
#include <setjmp.h>
#include <stdio.h>
#include <string.h>
#include <exception>
#include <cstdlib>
struct S { const char *n; ~S() { printf("  ~%s\n", n); } };
jmp_buf inner, outer;
__attribute__((noinline)) void work(int how) {
  if (how == 1) longjmp(inner, 7);
  if (how == 2) throw 42;
  if (how == 3) longjmp(outer, 9);
  if (how == 4) throw "str";
}
__attribute__((noinline)) void one(int how) {          // plain cleanup
  S s{"one"};
  int r = setjmp(inner);
  if (!r) work(how);
  printf("  one r=%d\n", r);
}
__attribute__((noinline)) void two(int how) {          // cleanup outside a try
  S a{"a"};
  int r = setjmp(inner);
  try { if (!r) work(how); }
  catch (int e) { printf("  caught %d\n", e); }
  printf("  two r=%d\n", r);
}
__attribute__((noinline)) void nested(int how) {       // two live objects
  S a{"a"}; S b{"b"};
  int r = setjmp(inner);
  if (!r) work(how);
  printf("  nested r=%d\n", r);
}
__attribute__((noinline)) void ne(int how) noexcept {  // terminate scope
  int r = setjmp(inner);
  if (!r) work(how);
  printf("  ne r=%d\n", r);
}
void drive(const char *name, void (*f)(int), int how) {
  printf("%s how=%d\n", name, how);
  if (int r = setjmp(outer)) { printf("  outer r=%d\n", r); return; }
  try { f(how); } catch (int e) { printf("  main caught %d\n", e); }
  catch (const char *e) { printf("  main caught %s\n", e); }
}
int main() {
  std::set_terminate([] { printf("  terminate\n"); fflush(stdout); abort(); });
  for (int h = 0; h < 5; h++) { drive("one", one, h); drive("two", two, h); drive("nested", nested, h); }
  drive("ne", ne, 0); drive("ne", ne, 1); drive("ne", ne, 2);
}
