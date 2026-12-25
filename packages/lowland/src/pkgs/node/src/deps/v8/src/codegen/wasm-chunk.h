// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef V8_CODEGEN_WASM_CHUNK_H_
#define V8_CODEGEN_WASM_CHUNK_H_

#include <cstdint>
#include <vector>

#include "src/handles/handles.h"

// Functions that V8 writes as WebAssembly at run time. A chunk is a module that
// shares the memory and function table of the program. Each of its functions is
// loaded into a table slot, which is its function pointer.

namespace v8::internal {

class Code;
class Isolate;

namespace wasm_chunk {

enum : uint8_t {
  kI32 = 0x7f,
  kI64 = 0x7e,
  kF32 = 0x7d,
  kF64 = 0x7c,
  kVoid = 0x40
};

using Bytes = std::vector<uint8_t>;

void AppendU32(Bytes* out, uint32_t value);
void AppendI64(Bytes* out, int64_t value);
void AppendSection(Bytes* out, uint8_t id, const Bytes& content);
Bytes MakeType(const Bytes& parameters, const Bytes& results);

struct Function {
  uint32_t type;  // An index into the types of the module.
  Bytes locals;   // The types of those after the parameters.
  Bytes code;     // Without the final end.
  size_t code_at = 0;  // Where the code is in the finished module.
};

// The first {slots} functions get table slots; the others are only called by
// those.
Bytes BuildModule(const std::vector<Bytes>& types,
                  std::vector<Function>* functions, uint32_t slots = 1);

// Loads a module with {count} functions into consecutive slots and returns the
// first, or 0. Runs on the isolate's thread.
Address Load(const Bytes& module, size_t count);

// Unloads those slots when the Code object dies or the isolate goes away, as
// Managed<> does for the C++ objects that heap objects own. {size} is what the
// garbage collector counts the module as.
void UnloadWithCode(Isolate* isolate, IndirectHandle<Code> code, Address slot,
                    size_t count, size_t size);

}  // namespace wasm_chunk
}  // namespace v8::internal

#endif  // V8_CODEGEN_WASM_CHUNK_H_
