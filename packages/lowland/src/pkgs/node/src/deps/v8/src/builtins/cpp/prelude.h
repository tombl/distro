// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// What the C++ that src/compiler/turboshaft/cpp-emitter.cc writes relies on.

#ifndef V8_BUILTINS_CPP_PRELUDE_H_
#define V8_BUILTINS_CPP_PRELUDE_H_

#include <stdint.h>

using u8 = uint8_t;
using u16 = uint16_t;
using u32 = uint32_t;
using u64 = uint64_t;
using i8 = int8_t;
using i16 = int16_t;
using i32 = int32_t;
using i64 = int64_t;
using f32 = float;
using f64 = double;

// Generated code has a stack of its own, where the garbage collector can find
// and update the tagged values.
extern __thread u32 v8_sp, v8_fp, v8_root;

struct V8Unwind {};
constexpr u32 v8_has_handler = 0x80000000u;

template <typename T>
struct __attribute__((packed, may_alias)) V8Unaligned {
  T value;
};
#define M(type, address) \
  (reinterpret_cast<V8Unaligned<type>*>((u32)(address))->value)
#define STORE(type, address, x) (void)(M(type, address) = (type)(x))
#define ATOMIC_LOAD(type, address) \
  v8_atomic_load(reinterpret_cast<type*>((u32)(address)))
#define ATOMIC_STORE(type, address, x) \
  __atomic_store_n(reinterpret_cast<type*>((u32)(address)), (type)(x), \
                   __ATOMIC_SEQ_CST)
#define MUSTTAIL [[clang::musttail]]
// The engine's own stack can't be measured. So every function that JavaScript
// recursion goes through takes a share of the C++ stack that V8 does measure,
// in proportion to what its frames need on the engine's stack.
#define NATIVE_FRAME(size) \
  char native_frame[size]; \
  __asm__ volatile("" : : "r"(native_frame))
#define LIKELY(x) __builtin_expect(!!(x), 1)
#define UNLIKELY(x) __builtin_expect(!!(x), 0)
#define V8_PAIR(lo, hi) ((u64)(u32)(lo) | (u64)(u32)(hi) << 32)
#define V8_DIRECT(type, target) (type &target)
#define V8_INLINE_FN static inline __attribute__((always_inline))

// A builtin that is written in C++ goes through an adaptor that builds its
// exit frame.
#define V8_CPP_ADAPTOR(name, adaptor)                                         \
  namespace v8::internal {                                                    \
  class Isolate;                                                              \
  uintptr_t Builtin_##name(int, uintptr_t*, Isolate*);                        \
  }                                                                           \
  u32 Builtins_##name(u32 target, u32 new_target, u32 argc, u32 context) {    \
    return adaptor(target, new_target, argc,                         \
                            (u32)&v8::internal::Builtin_##name, context);     \
  }

// These don't have descriptors that describe them.
u32 Builtins_JSEntry(u32 root, u32 new_target, u32 target, u32 receiver,
                     u32 argc, u32 argv);
u32 Builtins_JSConstructEntry(u32 root, u32 new_target, u32 target,
                              u32 receiver, u32 argc, u32 argv);
u32 Builtins_JSEntryTrampoline(u32 root, u32 new_target, u32 target,
                               u32 receiver, u32 argc, u32 argv);
u32 Builtins_JSConstructEntryTrampoline(u32 root, u32 new_target, u32 target,
                                        u32 receiver, u32 argc, u32 argv);
u32 Builtins_CEntry_Return1_ArgvOnStack_NoBuiltinExit(u32 function, u32 argc,
                                                      u32 context);
u64 Builtins_CEntry_Return2_ArgvOnStack_NoBuiltinExit(u32 function, u32 argc,
                                                      u32 context);
u32 Builtins_WasmCEntry(u32 function, u32 argc, u32 context);
void Builtins_DirectCEntry();
u32 Builtins_RegExpInterpreterTrampoline(u32, u32, u32, u32, u32, u32, u32,
                                         u32, u32);
u32 Builtins_RegExpExperimentalTrampoline(u32, u32, u32, u32, u32, u32, u32,
                                          u32, u32);

u32 v8_Call_ReceiverIsAny(u32 target, u32 argc, u32 context, u32 unused);
u32 v8_Call_ReceiverIsNullOrUndefined(u32 target, u32 argc, u32 context,
                                      u32 unused);
u32 v8_Call_ReceiverIsNotNullOrUndefined(u32 target, u32 argc, u32 context,
                                         u32 unused);
[[noreturn]] void v8_unreachable(const char* name);
bool v8_handles(u32 fp);
// Whether the C++ stack is above its limit, which NATIVE_FRAME counts against.
bool v8_native_stack_left();
u32 v8_take_exception();
// A function that catches exceptions has to put the C++ stack pointer back, which
// loaded code has no other access to.
extern "C" u32 v8_get_native_sp();
extern "C" void v8_set_native_sp(u32 sp);
u32 v8_deoptimize(u32 kind, u32 from, u32 r0, u32 r1);
u32 v8_builtin_entry(u32 builtin_smi);
void v8_barrier(u32 object, u32 slot, u32 value);
void v8_pointer_barrier(u32 object, u32 slot, u32 value);
void v8_ephemeron_barrier(u32 object, u32 slot, u32 value);
u32 v8_js_truncate_slow(f64 x);
f64 v8_f64_mod(f64 a, f64 b);
f64 v8_f64_pow(f64 a, f64 b);
f64 v8_f64_atan2(f64 a, f64 b);

// Optimized code starts with its table slot. Slots are small and code isn't.
V8_INLINE_FN u32 v8_code_entry(u32 code) {
  u32 start = M(u32, code + V8_CODE_INSTRUCTION_START - 1);
  return start < 0x100000 ? start : M(u32, start);
}

template <typename T>
V8_INLINE_FN T v8_atomic_load(T* p) {
  return __atomic_load_n(p, __ATOMIC_SEQ_CST);
}
V8_INLINE_FN f32 v8_bits_f32(u32 x) { return __builtin_bit_cast(f32, x); }
V8_INLINE_FN f64 v8_bits_f64(u64 x) { return __builtin_bit_cast(f64, x); }
V8_INLINE_FN u32 v8_f32_bits(f32 x) { return __builtin_bit_cast(u32, x); }
V8_INLINE_FN u64 v8_f64_bits(f64 x) { return __builtin_bit_cast(u64, x); }

template <typename T>
V8_INLINE_FN u32 v8_cas(u32 address, u32 expected, u32 value) {
  T e = (T)expected;
  __atomic_compare_exchange_n((T*)address, &e, (T)value, false,
                              __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
  return (u32)e;
}
template <>
inline u32 v8_cas<u64>(u32, u32, u32) = delete;
V8_INLINE_FN u64 v8_cas64(u32 address, u64 e, u64 value) {
  __atomic_compare_exchange_n((u64*)address, &e, value, false,
                              __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
  return e;
}

// ARM's division: no traps.
V8_INLINE_FN u32 v8_sdiv(u32 a, u32 b) {
  if (b == 0) return 0;
  if (b == ~0u) return 0u - a;
  return (u32)((i32)a / (i32)b);
}
V8_INLINE_FN u32 v8_udiv(u32 a, u32 b) { return b ? a / b : 0; }
V8_INLINE_FN u32 v8_smod(u32 a, u32 b) { return a - v8_sdiv(a, b) * b; }
V8_INLINE_FN u32 v8_umod(u32 a, u32 b) { return a - v8_udiv(a, b) * b; }
V8_INLINE_FN u32 v8_clz(u32 x) { return x ? __builtin_clz(x) : 32; }
V8_INLINE_FN u32 v8_ctz(u32 x) { return x ? __builtin_ctz(x) : 32; }

V8_INLINE_FN u32 v8_truncate_i32(f64 x) {
#if __wasm__
  return (u32)__builtin_wasm_trunc_saturate_s_i32_f64(x);
#else
  if (x != x) return 0;
  if (x <= -2147483648.0) return 0x80000000u;
  if (x >= 2147483647.0) return 0x7fffffffu;
  return (u32)(i32)x;
#endif
}
V8_INLINE_FN u32 v8_truncate_u32(f64 x) {
#if __wasm__
  return (u32)__builtin_wasm_trunc_saturate_u_i32_f64(x);
#else
  if (!(x > 0)) return 0;
  if (x >= 4294967295.0) return ~0u;
  return (u32)x;
#endif
}
V8_INLINE_FN u32 v8_fits_i32(f64 x) {
  return x > -2147483649.0 && x < 2147483648.0;
}
V8_INLINE_FN u32 v8_fits_u32(f64 x) { return x > -1.0 && x < 4294967296.0; }
V8_INLINE_FN u32 v8_js_truncate(f64 x) {
  if (LIKELY(v8_fits_i32(x))) return (u32)(i32)x;
  return v8_js_truncate_slow(x);
}

#if __wasm__
V8_INLINE_FN f64 v8_f64_min(f64 a, f64 b) { return __builtin_wasm_min_f64(a, b); }
V8_INLINE_FN f64 v8_f64_max(f64 a, f64 b) { return __builtin_wasm_max_f64(a, b); }
V8_INLINE_FN f32 v8_f32_min(f32 a, f32 b) { return __builtin_wasm_min_f32(a, b); }
V8_INLINE_FN f32 v8_f32_max(f32 a, f32 b) { return __builtin_wasm_max_f32(a, b); }
#else
#define V8_MINMAX(t)                                                       \
  V8_INLINE_FN t v8_##t##_min(t a, t b) {                                  \
    return a != a || b != b ? a + b                                        \
           : a == b         ? (__builtin_signbit(a) ? a : b)               \
                            : (a < b ? a : b);                             \
  }                                                                        \
  V8_INLINE_FN t v8_##t##_max(t a, t b) {                                  \
    return a != a || b != b ? a + b                                        \
           : a == b         ? (__builtin_signbit(a) ? b : a)               \
                            : (a > b ? a : b);                             \
  }
V8_MINMAX(f32)
V8_MINMAX(f64)
#endif

#define V8_F64_UNARY(V)                                                   \
  V(Abs, __builtin_fabs) V(Negate, -) V(RoundDown, __builtin_floor)       \
  V(RoundUp, __builtin_ceil) V(RoundToZero, __builtin_trunc)              \
  V(RoundTiesEven, __builtin_rint) V(Sqrt, __builtin_sqrt)
#define V(name, f) \
  V8_INLINE_FN f64 v8_f64_##name(f64 x) { return f(x); } \
  V8_INLINE_FN f32 v8_f32_##name(f32 x) { return (f32)f((f64)x); }
V8_F64_UNARY(V)
#undef V
// Compilers fold x - 0.0, and a signalling NaN could look like the hole.
V8_INLINE_FN f64 v8_f64_SilenceNaN(f64 x) {
  return x != x ? v8_bits_f64(0x7ff8000000000000) : x;
}
V8_INLINE_FN f32 v8_f32_SilenceNaN(f32 x) {
  return x != x ? v8_bits_f32(0x7fc00000) : x;
}

#define V8_F64_LIBM(V)                                                     \
  V(Log) V(Log2) V(Log10) V(Log1p) V(Expm1) V(Exp) V(Sin) V(Cos) V(Tan)    \
  V(Asin) V(Acos) V(Atan) V(Sinh) V(Cosh) V(Tanh) V(Asinh) V(Acosh)        \
  V(Atanh) V(Cbrt)
#define V(name) f64 v8_f64_##name(f64 x);
V8_F64_LIBM(V)
#undef V

#endif  // V8_BUILTINS_CPP_PRELUDE_H_
