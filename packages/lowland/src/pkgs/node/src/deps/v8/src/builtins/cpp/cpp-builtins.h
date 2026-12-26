// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef V8_BUILTINS_CPP_CPP_BUILTINS_H_
#define V8_BUILTINS_CPP_CPP_BUILTINS_H_

#include <cstdint>

#include "src/common/globals.h"

// The builtins as C++ functions, in the order of their ids. Only binaries that
// link the C++ that mksnapshot writes have this table; the others run the
// embedded blob.
extern "C" __attribute__((weak)) const void* const v8_cpp_builtins[];
extern __attribute__((weak)) __thread uint32_t v8_sp;

namespace v8::internal {

enum class Builtin : int32_t;

inline bool UsesCppBuiltins() { return v8_cpp_builtins != nullptr; }
inline Address CppBuiltinStart(Builtin builtin) {
  return reinterpret_cast<Address>(v8_cpp_builtins[static_cast<int>(builtin)]);
}
V8_EXPORT_PRIVATE Builtin LookupCppBuiltin(Address address);

// Set in a frame of generated C++ while it makes a call that has a handler.
constexpr uint32_t kCppFrameHasHandler = 0x80000000u;

}  // namespace v8::internal

#endif  // V8_BUILTINS_CPP_CPP_BUILTINS_H_
