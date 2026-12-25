/* A libffi backend for wasm32 Linux, written in C alone.
 *
 * WebAssembly calls a function pointer only through the function's exact type,
 * and a program can't make new types as it runs. So this has a compiled call
 * for each type it knows: any 4 arguments, up to 16 that are pointers or 32-bit
 * integers, and up to 9 with one or two 64-bit or floating ones among them, or 7
 * if the result is a pointer or 32-bit integer. A call of any other type says so
 * and aborts.
 *
 * As on other machines, the function may take fewer arguments than it is given, or
 * one or two more, and may return something where nothing is expected, or the
 * other way round. GLib's signal handlers do all of these.
 *
 * A closure would need a new function, so ffi_closure_alloc() returns NULL.
 */
#include <ffi.h>
#include <ffi_common.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef union { uint32_t i; uint64_t I; float f; double d; } value;
enum { VOID = -1, I32, I64, F32, F64, MEMORY };
#define MAX_ARGS 16

#define CALL(result, types, values)                                          \
  if (__builtin_wasm_test_function_pointer_signature((result##_T(*) types)fn)) { \
    result##_SET((result##_T(*) types)fn) values;                            \
    return 1;                                                                \
  }                                                                          \
  return 0;
#define VOID_T void
#define VOID_SET
#define I32_T uint32_t
#define I32_SET r->i =
#define I64_T uint64_t
#define I64_SET r->I =
#define F32_T float
#define F32_SET r->f =
#define F64_T double
#define F64_SET r->d =

/* Calls fn if this is its type. The key has the types of its arguments: 1, then two bits for each. */
static int try_call(int result, uint64_t key, void (*fn)(void), value *a, value *r) {
#define ARG_N(n) uint32_t i##n = a[n].i; uint64_t I##n = a[n].I; float f##n = a[n].f; double d##n = a[n].d;
  /* Reading each in every way once is much smaller than doing it in every call. */
  ARG_N(0) ARG_N(1) ARG_N(2) ARG_N(3) ARG_N(4) ARG_N(5) ARG_N(6) ARG_N(7) ARG_N(8) ARG_N(9)
  ARG_N(10) ARG_N(11) ARG_N(12) ARG_N(13) ARG_N(14) ARG_N(15)
  switch (result) {
#include "calls.h" /* from calls.awk */
  }
  return 0;
}

/* A struct that holds a single scalar is passed as the scalar. */
static ffi_type *unwrap(ffi_type *type) {
  ffi_type *t = type;
  while (t->type == FFI_TYPE_STRUCT && t->elements[0] && !t->elements[1] &&
         t->elements[0]->size == t->size)
    t = t->elements[0];
  return t->type == FFI_TYPE_STRUCT ? type : t;
}

static int class_of(ffi_type *type) {
  switch (type->type) {
    case FFI_TYPE_VOID: return VOID;
    case FFI_TYPE_SINT64: case FFI_TYPE_UINT64: return I64;
    case FFI_TYPE_FLOAT: return F32;
    case FFI_TYPE_DOUBLE: return F64;
    case FFI_TYPE_STRUCT: case FFI_TYPE_LONGDOUBLE: return type->size ? MEMORY : VOID;
    default: return I32;
  }
}

static value load(ffi_type *type, void *p) {
  value v = {0};
  switch (type->type) {
    case FFI_TYPE_SINT8: v.i = *(int8_t *)p; break;
    case FFI_TYPE_UINT8: v.i = *(uint8_t *)p; break;
    case FFI_TYPE_SINT16: v.i = *(int16_t *)p; break;
    case FFI_TYPE_UINT16: v.i = *(uint16_t *)p; break;
    default: memcpy(&v, p, type->size);
  }
  return v;
}

ffi_status FFI_HIDDEN ffi_prep_cif_machdep(ffi_cif *cif) {
  if (cif->abi != FFI_WASM32) return FFI_BAD_ABI;
  if (!cif->flags) cif->nfixedargs = cif->nargs;
  if (cif->rtype->type == FFI_TYPE_COMPLEX) return FFI_BAD_TYPEDEF;
  for (unsigned i = 0; i < cif->nargs; i++)
    if (cif->arg_types[i]->type == FFI_TYPE_COMPLEX) return FFI_BAD_TYPEDEF;
  return FFI_OK;
}

ffi_status FFI_HIDDEN ffi_prep_cif_machdep_var(ffi_cif *cif, unsigned fixed, unsigned total) {
  cif->flags = 1; /* variadic */
  cif->nfixedargs = fixed;
  return FFI_OK;
}

static _Noreturn void unknown(void (*fn)(void), int result, unsigned n, uint64_t key) {
  char args[MAX_ARGS + 1] = {0};
  for (unsigned i = n; i-- > 0; key >>= 2) args[i] = "ijfd"[key & 3];
  fprintf(stderr, "libffi: can't call function %p as %c(%s)%s\n", (void *)fn,
          "vijfd"[result + 1], args, n == MAX_ARGS ? " with this many arguments" : "");
  abort();
}

void ffi_call(ffi_cif *cif, void (*fn)(void), void *rvalue, void **avalue) {
  value a[MAX_ARGS] = {0}, r = {0};
  uint64_t key = 1;
  unsigned n = 0;
  ffi_type *rtype = unwrap(cif->rtype);
  int result = class_of(rtype);

#define ARG(t, m, v)                                           \
  do {                                                         \
    if (n == MAX_ARGS) unknown(fn, result, n, key);            \
    a[n++].m = (v);                                            \
    key = key << 2 | (t);                                      \
  } while (0)

  /* The caller gives the address for a result in memory. */
  if (result == MEMORY) {
    ARG(I32, i, (uint32_t)(rvalue ? rvalue : __builtin_alloca_with_align(rtype->size, 128)));
    result = VOID;
  }

  /* Variable arguments go in memory too, each at its own alignment. */
  char *list = 0, *next = 0;
  if (cif->flags) list = next = __builtin_alloca_with_align(16 * (cif->nargs - cif->nfixedargs) + 1, 128);

  for (unsigned i = 0; i < cif->nargs; i++) {
    ffi_type *type = unwrap(cif->arg_types[i]);
    int class = class_of(type);
    void *p = avalue[i], *copy;
    if (class == VOID) continue; /* an empty struct */
    if (class == MEMORY && type->type == FFI_TYPE_STRUCT) {
      /* The function owns its copy. */
      copy = memcpy(__builtin_alloca_with_align(type->size, 128), p, type->size);
      p = &copy;
      type = &ffi_type_pointer;
      class = I32;
    }
    if (i >= cif->nfixedargs) {
      size_t size = class == MEMORY ? 16 : class == I64 || class == F64 ? 8 : 4;
      value v[2];
      if (class == MEMORY) memcpy(v, p, 16); else v[0] = load(type, p);
      next = (char *)FFI_ALIGN(next, size);
      memcpy(next, v, size);
      next += size;
    } else if (class == MEMORY) { /* a long double is two halves */
      ARG(I64, I, ((uint64_t *)p)[0]);
      ARG(I64, I, ((uint64_t *)p)[1]);
    } else {
      ARG(class, I, load(type, p).I);
    }
  }
  if (cif->flags) ARG(I32, i, (uint32_t)list);

  int found = try_call(result, key, fn, a, &r);
  /* From two more arguments, which are 0, to none. */
  for (uint64_t k = key << 4; !found && k; k >>= 2)
    for (int other = VOID; !found && other <= F64; other++)
      if (other == result || result == VOID || (result == I32 && other == VOID))
        found = try_call(other, k, fn, a, &r);
  if (!found) unknown(fn, result, n, key);

  if (!rvalue || result == VOID) return;
  if (result == I32 && cif->rtype->type != FFI_TYPE_STRUCT) *(ffi_arg *)rvalue = load(rtype, &r).i;
  else memcpy(rvalue, &r, rtype->size);
}

void *ffi_closure_alloc(size_t size, void **code) { return NULL; }
void ffi_closure_free(void *closure) {}
ffi_status ffi_prep_closure_loc(ffi_closure *closure, ffi_cif *cif,
                                void (*fun)(ffi_cif *, void *, void **, void *),
                                void *user_data, void *codeloc) {
  return FFI_BAD_ABI;
}
