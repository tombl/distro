"""Writes a libffi backend for wasm32 that needs no JavaScript.

WebAssembly can call a function pointer only through its exact type, and a
static program can't make new types, so this has a compiled call for each
signature: every mix of up to 4 arguments, up to 16 pointers or integers, and
5 to 8 of those with one 64-bit or floating argument among them.
Closures would need a new function for each, so making one fails.
"""
import itertools
T = "iIfd"; C = dict(i="uint32_t", I="uint64_t", f="float", d="double"); R = " " + T
sigs = {"".join(p) for n in range(5) for p in itertools.product(T, repeat=n)} | {"i" * n for n in range(17)}
sigs |= {"i" * k + t + "i" * (n - 1 - k) for n in range(5, 9) for k in range(n) for t in "Ifd"}
key = lambda r, s: R.index(r) | len(s) << 3 | sum(T.index(c) << (8 + 2 * i) for i, c in enumerate(s))
print('''#include <ffi.h>
#include <ffi_common.h>
#include <alloca.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef union { uint32_t i; uint64_t I; float f; double d; } value;

/* The C ABI passes a struct with one scalar in it as that scalar, and any other by address. */
static ffi_type *lone(ffi_type *t) {
  while (t->type == FFI_TYPE_STRUCT && t->elements[0] && !t->elements[1]) t = t->elements[0];
  return t;
}

static int class_of(ffi_type *t) {
  switch (lone(t)->type) {
    case FFI_TYPE_VOID: return -1;
    case FFI_TYPE_FLOAT: return 2;
    case FFI_TYPE_DOUBLE: return 3;
    case FFI_TYPE_UINT64: case FFI_TYPE_SINT64: return 1;
    default: return 0;
  }
}

static value load(ffi_type *t, void *p) {
  value v = {0};
  switch (lone(t)->type) {
    case FFI_TYPE_UINT8: v.i = *(uint8_t *)p; break;
    case FFI_TYPE_SINT8: v.i = *(int8_t *)p; break;
    case FFI_TYPE_UINT16: v.i = *(uint16_t *)p; break;
    case FFI_TYPE_SINT16: v.i = *(int16_t *)p; break;
    case FFI_TYPE_STRUCT: v.i = (uint32_t)p; break;
    case FFI_TYPE_UINT64: case FFI_TYPE_SINT64: case FFI_TYPE_DOUBLE: memcpy(&v, p, 8); break;
    default: memcpy(&v, p, 4);
  }
  return v;
}

ffi_status FFI_HIDDEN ffi_prep_cif_machdep(ffi_cif *cif) {
  if (cif->abi != FFI_WASM32) return FFI_BAD_ABI;
  if (cif->rtype->type == FFI_TYPE_LONGDOUBLE || cif->rtype->type == FFI_TYPE_COMPLEX) return FFI_BAD_TYPEDEF;
  for (unsigned i = 0; i < cif->nargs; i++)
    if (cif->arg_types[i]->type == FFI_TYPE_LONGDOUBLE || cif->arg_types[i]->type == FFI_TYPE_COMPLEX) return FFI_BAD_TYPEDEF;
  cif->nfixedargs = cif->nargs;
  return FFI_OK;
}

ffi_status FFI_HIDDEN ffi_prep_cif_machdep_var(ffi_cif *cif, unsigned int nfixed, unsigned int ntotal) {
  ffi_status s = ffi_prep_cif_machdep(cif);
  cif->nfixedargs = nfixed;
  cif->flags = 1; /* variadic */
  return s;
}

void ffi_call(ffi_cif *cif, void (*fn)(void), void *rvalue, void **avalue) {
  value a[16], r = {0};
  unsigned n = 0;
  int sret = lone(cif->rtype)->type == FFI_TYPE_STRUCT, rc = class_of(cif->rtype);
  uint64_t types = 0;
  if (sret) { a[n++].i = (uint32_t)(rvalue ? rvalue : alloca(cif->rtype->size)); rc = -1; }
  if (cif->nfixedargs + sret + (cif->flags == 1) > 16) abort();
  for (unsigned i = 0; i < cif->nfixedargs; i++) {
    types |= (uint64_t)class_of(cif->arg_types[i]) << (2 * n);
    a[n++] = load(cif->arg_types[i], avalue[i]);
  }
  if (cif->flags == 1) {
    /* Variable arguments go in memory, each at its alignment. */
    size_t size = 16;
    for (unsigned i = cif->nfixedargs; i < cif->nargs; i++) size += 16;
    char *list = alloca(size), *p = list;
    for (unsigned i = cif->nfixedargs; i < cif->nargs; i++) {
      value v = load(cif->arg_types[i], avalue[i]);
      size_t w = class_of(cif->arg_types[i]) & 1 ? 8 : 4;
      p = (char *)(((uintptr_t)p + w - 1) & -w);
      memcpy(p, &v, w);
      p += w;
    }
    a[n++].i = (uint32_t)list;
  }
  switch ((uint64_t)(rc + 1) | n << 3 | types << 8) {''')
for r in R:
    for s in sorted(sigs, key=lambda s: (len(s), s)):
        args = ", ".join(f"a[{i}].{c}" for i, c in enumerate(s)); proto = ", ".join(C[c] for c in s) or "void"
        print(f"    case {key(r, s)}ull: {'r.' + r + ' = ' if r != ' ' else ''}(({C.get(r, 'void')} (*)({proto}))fn)({args}); break;")
print('''    default: abort();
  }
  if (!rvalue || rc < 0) return;
  if (rc == 0) *(ffi_arg *)rvalue = r.i;
  else if (rc == 2) *(float *)rvalue = r.f;
  else memcpy(rvalue, &r, 8);
}

void *ffi_closure_alloc(size_t size, void **code) { return NULL; }
void ffi_closure_free(void *closure) {}
ffi_status ffi_prep_closure_loc(ffi_closure *closure, ffi_cif *cif, void (*fun)(ffi_cif *, void *, void **, void *), void *user_data, void *codeloc) {
  return FFI_BAD_ABI;
}''')
