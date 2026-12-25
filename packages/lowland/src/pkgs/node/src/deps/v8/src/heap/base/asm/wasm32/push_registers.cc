// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// WebAssembly has no registers to push. Its locals are out of reach of a stack
// scan, so conservative scanning only sees pointers that Clang keeps in linear
// memory. Callers that hold garbage-collected objects need precise handles.

namespace heap::base {
class Stack;
extern "C" __attribute__((noinline)) void PushAllRegistersAndIterateStack(
    Stack* stack, void* argument, void (*callback)(Stack*, void*, const void*)) {
  callback(stack, argument, __builtin_frame_address(0));
}
}  // namespace heap::base
