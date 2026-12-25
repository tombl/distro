/* WebAssembly lacks some of what GLib asks for in toolchain-requirements.md. */
#pragma once
#include <glib.h>

#ifdef __wasm__
#include <errno.h>

/* There is no fork(), and what still calls it handles its failure. */
#define fork() (errno = ENOSYS, (pid_t) -1)

/* An indirect call traps unless the function has exactly the type it is called
 * as. Callbacks often take fewer arguments than they are given, or return
 * something else. So this finds a function's type, and calls it as that. All
 * arguments and results must be pointers or 32-bit integers. */
static G_GNUC_UNUSED gintptr
g_call (void (*f) (void), gintptr a, gintptr b, gintptr c, gintptr d, gintptr e)
{
#define TRY(types, values) \
  if (__builtin_wasm_test_function_pointer_signature ((gintptr (*) types) f)) \
    return ((gintptr (*) types) f) values; \
  if (__builtin_wasm_test_function_pointer_signature ((void (*) types) f)) \
    return ((void (*) types) f) values, 0;
  TRY ((gintptr, gintptr), (a, b))
  TRY ((gintptr), (a))
  TRY ((gintptr, gintptr, gintptr), (a, b, c))
  TRY ((void), ())
  TRY ((gintptr, gintptr, gintptr, gintptr), (a, b, c, d))
  TRY ((gintptr, gintptr, gintptr, gintptr, gintptr), (a, b, c, d, e))
#undef TRY
  g_error ("Callback %p takes arguments that its caller can't give", f);
}
#define G_CALL5(f, a, b, c, d, e, ...) \
  g_call ((void (*) (void)) (f), (gintptr) (a), (gintptr) (b), (gintptr) (c), (gintptr) (d), (gintptr) (e))
#define G_CALL(f, ...) G_CALL5 (f, __VA_ARGS__, 0, 0, 0, 0)
#else
#define G_CALL(f, ...) (f) (__VA_ARGS__)
#endif
