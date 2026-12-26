// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef V8_EXECUTION_ARM_WASM_HOST_CALL_H_
#define V8_EXECUTION_ARM_WASM_HOST_CALL_H_

#include <cstdint>
#include <tuple>
#include <type_traits>

#include "src/base/macros.h"
#include "src/builtins/cpp/cpp-builtins.h"
#include "src/common/globals.h"

#if V8_HOST_ARCH_WASM32

namespace v8::internal {

// WebAssembly checks the signature of an indirect call, so the simulator can't
// call every C function through one generic type. Each function that generated
// code can call registers an adapter for its own type here.
struct HostCallState {
  const int32_t* r;      // r0 - r3
  const int32_t* stack;  // the arguments after those
  const double* d;       // d0 - d7
  int gp = 0;
  int fp = 0;
  int32_t NextWord() {
    int i = gp++;
    return i < 4 ? r[i] : stack[i - 4];
  }
  int64_t NextPair() {
    gp += gp & 1;
    uint32_t lo = NextWord();
    uint32_t hi = NextWord();
    return static_cast<int64_t>(uint64_t{hi} << 32 | lo);
  }
};

struct HostCallResult {
  enum { kNone, kWord, kPair, kDouble } kind = kNone;
  int64_t i = 0;
  double d = 0;
};

using HostCall = HostCallResult (*)(Address function, HostCallState state);

void RegisterHostCall(Address function, HostCall call);
HostCall LookupHostCall(Address function);

template <typename T>
T NextHostArg(HostCallState& s) {
  if constexpr (std::is_floating_point_v<T>) {
    return static_cast<T>(s.d[s.fp++]);
  } else if constexpr (sizeof(T) == 8) {
    return static_cast<T>(s.NextPair());
  } else if constexpr (std::is_pointer_v<T>) {
    return reinterpret_cast<T>(s.NextWord());
  } else {
    return static_cast<T>(s.NextWord());
  }
}

// Generated C++ calls every function as if it returned something: the
// descriptors don't say which functions don't.
template <auto f, typename... Args>
uint32_t CallReturningWord(Args... args) {
  f(args...);
  return 0;
}

template <auto f, typename R, typename... Args>
Address HostFunctionAddress(R (*)(Args...)) {
  if (UsesCppBuiltins()) {
    if constexpr (std::is_void_v<R>) {
      return reinterpret_cast<Address>(&CallReturningWord<f, Args...>);
    } else {
      return reinterpret_cast<Address>(f);
    }
  }
  Address address = reinterpret_cast<Address>(f);
  RegisterHostCall(address, [](Address function, HostCallState s) {
    auto target = reinterpret_cast<R (*)(Args...)>(function);
    // Braces evaluate the arguments from left to right.
    std::tuple<std::decay_t<Args>...> args{
        NextHostArg<std::decay_t<Args>>(s)...};
    HostCallResult result;
    if constexpr (std::is_void_v<R>) {
      std::apply(target, args);
    } else {
      R value = std::apply(target, args);
      if constexpr (std::is_floating_point_v<R>) {
        result.kind = HostCallResult::kDouble;
        result.d = value;
      } else if constexpr (sizeof(R) == 8) {
        result.kind = HostCallResult::kPair;
        result.i = base::bit_cast<int64_t>(value);
      } else if constexpr (std::is_pointer_v<R>) {
        result.kind = HostCallResult::kWord;
        result.i = reinterpret_cast<intptr_t>(value);
      } else {
        result.kind = HostCallResult::kWord;
        result.i = static_cast<int32_t>(value);
      }
    }
    return result;
  });
  return address;
}

}  // namespace v8::internal

#endif  // V8_HOST_ARCH_WASM32
#endif  // V8_EXECUTION_ARM_WASM_HOST_CALL_H_
