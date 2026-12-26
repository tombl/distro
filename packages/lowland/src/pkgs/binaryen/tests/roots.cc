// SPDX-License-Identifier: MIT
// Scans its own stack for the one pointer each function below holds, as a
// conservative garbage collector does, and says whether that was there.

#include <pthread.h>
#include <setjmp.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define NOINLINE __attribute__((noinline))

static thread_local char *top;
static thread_local bool result;
static thread_local uintptr_t hidden; // the pointer, inverted
static volatile int sink, zero;

// Overwrites what earlier calls left below.
NOINLINE static void clear() {
  volatile char space[8192];
  for (char volatile &byte : space) byte = 0;
}
NOINLINE static bool on_stack() {
  volatile uintptr_t here = 0;
  for (uintptr_t *p = (uintptr_t *)&here; (char *)p < top; p++)
    if (*p == ~hidden) return true;
  return false;
}
NOINLINE static int scan() {
  clear();
  result = on_stack();
  return 1;
}
NOINLINE static char *make() {
  char *p = (char *)calloc(16, 1);
  hidden = ~(uintptr_t)p;
  return p;
}
NOINLINE static void use(char *p, int n = 0) { sink = p[n]; }

NOINLINE static void local() {
  char *p = make();
  scan();
  use(p);
}
// make()'s result stays on WebAssembly's operand stack during scan().
NOINLINE static void operand() { use(make(), scan()); }
NOINLINE static void callee(char *p) {
  scan();
  use(p);
}
NOINLINE static void parameter() { callee(make()); }

// Clang copies a pair of pointers as one 64-bit integer.
struct pair {
  char *a, *b;
};
static thread_local pair from, to;
NOINLINE static void fill() { from = {make(), nullptr}; }
NOINLINE static void pair_of_pointers() {
  fill();
  pair copy = from;
  memset(&from, 0, sizeof from);
  scan();
  to = copy;
  use(to.a);
}

static thread_local jmp_buf env;
NOINLINE static void jump() {
  if (!zero) longjmp(env, 1);
}
NOINLINE static void before_longjmp() {
  char *p = make();
  if (setjmp(env) == 0) {
    scan();
    jump();
  } else {
    use(p);
  }
}
NOINLINE static void after_longjmp() {
  char *p = make();
  if (setjmp(env) == 0) {
    jump();
  } else {
    scan();
    use(p);
  }
}

NOINLINE static void raise() {
  if (!zero) throw 1;
}
NOINLINE static void before_throw() {
  char *p = make();
  try {
    scan();
    raise();
  } catch (int) {
    use(p);
  }
}
NOINLINE static void in_catch() {
  char *p = make();
  try {
    raise();
  } catch (int) {
    scan();
    use(p);
  }
}

static void *run(void *where) {
  pthread_attr_t attr;
  void *low;
  size_t size;
  if (pthread_getattr_np(pthread_self(), &attr) || pthread_attr_getstack(&attr, &low, &size)) abort();
  top = (char *)low + size;
#define TEST(f) f(), printf("%s " #f " %s\n", (char *)where, result ? "found" : "missed")
  TEST(local);
  TEST(operand);
  TEST(parameter);
  TEST(pair_of_pointers);
  TEST(before_longjmp);
  TEST(after_longjmp);
  TEST(before_throw);
  TEST(in_catch);
  return nullptr;
}

int main() {
  run((void *)"main");
  pthread_t thread;
  if (pthread_create(&thread, nullptr, run, (void *)"thread")) return 1;
  return pthread_join(thread, nullptr);
}
