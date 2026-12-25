// SPDX-License-Identifier: MIT
// longjmp() returns to a setjmp() in the function that owns `object`. Nothing
// leaves the object's scope, so its destructor must not run until the function
// returns. See README.md.
#include <csetjmp>
#include <cstdio>
#include <memory>

struct Object {
  ~Object() { fprintf(stderr, "  destroyed %p\n", (void *)this); }
  int value = 42;
};

static jmp_buf target;

__attribute__((noinline)) static void work(const Object *object, bool fail) {
  if (fail) longjmp(target, 1);
  fprintf(stderr, "  worked, value %d\n", object->value);
}

__attribute__((noinline)) static void run(bool fail) {
  auto object = std::make_unique<Object>();
  fprintf(stderr, "  made %p\n", (void *)object.get());
  if (setjmp(target)) {
    fprintf(stderr, "  jumped, holding %p\n", (void *)object.get());
    return;
  }
  work(object.get(), fail);
}

int main() {
  fprintf(stderr, "without longjmp:\n");
  run(false);
  fprintf(stderr, "with longjmp:\n");
  run(true);
  fprintf(stderr, "done\n");
}
