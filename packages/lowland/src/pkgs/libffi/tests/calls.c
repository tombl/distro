/* Calls through libffi: what a function gets, and what comes back. */
#include <assert.h>
#include <ffi.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef struct { int a; double b; } pair;
typedef struct { float only; } single;

static double mixed(int8_t a, double b, uint16_t c, int64_t d) { return a + b * 10 + c * 100 + d * 1000.0; }
static int many(int a, void *b, int c, int d, int e, int f, int g, int h, int i, int j, int k, int l,
                int m, int n, int o, int p) {
  return a + 2 * (b != 0) + 3 * c + 4 * d + 5 * e + 6 * f + 7 * g + 8 * h + 9 * i + 10 * j + 11 * k +
         12 * l + 13 * m + 14 * n + 15 * o + 16 * p;
}
static int wide(int a, int b, double c, int d, int e, int64_t f, int g) {
  return a + 2 * b + 3 * c + 4 * d + 5 * e + 6 * f + 7 * g;
}
static int8_t negative(void) { return -3; }
static pair swap(pair p) { pair r = { p.b, p.a }; p.a = 0; return r; }
static single twice(single s) { s.only *= 2; return s; }
static long double half(long double x) { return x / 2; }
static int sum(int n, ...) {
  va_list list;
  va_start(list, n);
  int total = va_arg(list, int);
  total += va_arg(list, double) * 10;
  total += va_arg(list, int) * 100;
  total += va_arg(list, int64_t) * 1000;
  va_end(list);
  return total * n;
}
static int calls;
static void fewer(int a) { calls += a; }
static int more(int a, int b, int c) { calls += a + b; return c; }

#define CALL(fn, ret, result, ...)                                             \
  do {                                                                         \
    ffi_type *types[] = { __VA_ARGS__ };                                       \
    ffi_cif cif;                                                               \
    assert(ffi_prep_cif(&cif, FFI_DEFAULT_ABI, sizeof types / sizeof *types, ret, types) == FFI_OK); \
    ffi_call(&cif, FFI_FN(fn), result, args);                                  \
  } while (0)
#define I &ffi_type_sint

int main(int argc, char **argv) {
  {
    int8_t a = -1; double b = 0.5; uint16_t c = 65535; int64_t d = (int64_t)1 << 40;
    void *args[] = { &a, &b, &c, &d };
    double r;
    CALL(mixed, &ffi_type_double, &r, &ffi_type_sint8, &ffi_type_double, &ffi_type_uint16, &ffi_type_sint64);
    assert(r == -1 + 5 + 6553500 + 1000.0 * ((int64_t)1 << 40));
  }
  {
    int v[16];
    void *args[16];
    for (int i = 0; i < 16; i++) { v[i] = i + 1; args[i] = &v[i]; }
    ffi_arg r;
    CALL(many, I, &r, I, &ffi_type_pointer, I, I, I, I, I, I, I, I, I, I, I, I, I, I);
    assert((int)r == 1494); /* the sum of squares up to 16, but a pointer counts as 1 */
  }
  {
    int a = 1, b = 2, d = 4, e = 5, g = 7; double c = 3; int64_t f = 6;
    void *args[] = { &a, &b, &c, &d, &e, &f, &g };
    ffi_arg r;
    CALL(wide, I, &r, I, I, &ffi_type_double, I, I, &ffi_type_sint64, I);
    assert((int)r == 140);
  }
  {
    ffi_cif cif;
    ffi_sarg r = 0;
    assert(ffi_prep_cif(&cif, FFI_DEFAULT_ABI, 0, &ffi_type_sint8, 0) == FFI_OK);
    ffi_call(&cif, FFI_FN(negative), &r, 0);
    assert(r == -3);
  }
  {
    ffi_type *members[] = { I, &ffi_type_double, 0 };
    ffi_type type = { .type = FFI_TYPE_STRUCT, .elements = members };
    pair p = { 3, 4 }, r;
    void *args[] = { &p };
    CALL(swap, &type, &r, &type);
    assert(r.a == 4 && r.b == 3 && p.a == 3);
  }
  {
    ffi_type *members[] = { &ffi_type_float, 0 };
    ffi_type type = { .type = FFI_TYPE_STRUCT, .elements = members };
    single s = { 1.5f }, r;
    void *args[] = { &s };
    CALL(twice, &type, &r, &type);
    assert(r.only == 3);
  }
  {
    long double x = 5, r;
    void *args[] = { &x };
    CALL(half, &ffi_type_longdouble, &r, &ffi_type_longdouble);
    assert(r == 2.5L);
  }
  {
    int n = 2, a = 1, c = 3; double b = 2; int64_t d = 4;
    void *args[] = { &n, &a, &b, &c, &d };
    ffi_type *types[] = { I, I, &ffi_type_double, I, &ffi_type_sint64 };
    ffi_cif cif;
    ffi_arg r;
    assert(ffi_prep_cif_var(&cif, FFI_DEFAULT_ABI, 1, 5, I, types) == FFI_OK);
    ffi_call(&cif, FFI_FN(sum), &r, args);
    assert((int)r == 2 * 4321);
  }
  { /* A function that takes fewer arguments than it is given, or more. */
    int a = 5, b = 6;
    void *args[] = { &a, &b };
    CALL(fewer, &ffi_type_void, 0, I, I);
    assert(calls == 5);
    CALL(more, &ffi_type_void, 0, I, I);
    assert(calls == 16);
  }
  {
    void *code;
    assert(!ffi_closure_alloc(sizeof(ffi_closure), &code));
  }
  puts("calls work");
  if (argc > 1) { /* a type that nothing was compiled for */
    double v = 1;
    void *args[] = { &v, &v, &v, &v, &v };
    ffi_type *f = &ffi_type_double;
    fflush(stdout);
    CALL(mixed, f, &v, f, f, f, f, f);
  }
}
