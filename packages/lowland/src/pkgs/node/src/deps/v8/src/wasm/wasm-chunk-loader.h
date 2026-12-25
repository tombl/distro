// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef V8_WASM_WASM_CHUNK_LOADER_H_
#define V8_WASM_WASM_CHUNK_LOADER_H_

#if !V8_ENABLE_WEBASSEMBLY
#error This header should only be included if WebAssembly is enabled.
#endif  // !V8_ENABLE_WEBASSEMBLY

#include <cstdint>

#include "src/common/globals.h"

// On hosts that are WebAssembly themselves, V8 can't make machine code. There
// the "instructions" of a WasmCode are a record from which a function of a
// WebAssembly module can be made, and the kernel adds that to the process:
//
//   word 0      the table slot of the function, or 0 before it is loaded
//   word 1      the offset of the record
//   word 2...   one word per call, whose address is the call's pc
//   the record  numbers of types, patches, locals, bytes of code, and bytes of
//               code of the function that all traps call (0: there is none);
//               the type of that one; each type as its size and bytes; each
//               patch as its kind, position in the code and value; the types of
//               the locals; and the code of both functions
//
// The code pointer table holds an address in V8's jump table or of such a
// record until the function is first called, and its table slot after that.

namespace v8::internal {
class Isolate;
}  // namespace v8::internal

namespace v8::internal::wasm {

class WasmCode;

// Table slots are smaller than this, and addresses of code aren't.
constexpr int32_t kFirstUnloadedCodeAddress = 0x100000;

enum class WasmCodePatch : uint32_t {
  // The address of the value-th byte of the instructions.
  kPc,
  // The address of the entry of function number `value` in the code pointer
  // table, and its index there.
  kEntry,
  kPointer,
};

// Compiles the function that an entry of the code pointer table stands for,
// unless that has happened, loads it, and returns its table slot.
uint32_t LoadWasmCode(uint32_t* entry);
void UnloadWasmCode(WasmCode* code);

// Has the signature of a runtime function.
Address ThrowCantCompile(int argc, Address* argv, Isolate* isolate);

}  // namespace v8::internal::wasm

#endif  // V8_WASM_WASM_CHUNK_LOADER_H_
