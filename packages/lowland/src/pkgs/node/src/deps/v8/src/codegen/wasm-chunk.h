// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef V8_CODEGEN_WASM_CHUNK_H_
#define V8_CODEGEN_WASM_CHUNK_H_

#include <cstdint>

#include "src/base/vector.h"
#include "src/handles/handles.h"
#include "src/zone/zone-containers.h"

// Functions that V8 writes as WebAssembly at run time. A chunk is a module that
// shares the memory and function table of the program. Its first function is
// loaded into a table slot, which is its function pointer.

namespace v8::internal {

class Code;
class Isolate;
namespace wasm {
class WasmModuleBuilder;
class ZoneBuffer;
}  // namespace wasm

namespace wasm_chunk {

// Adds what all chunks have, which is the imports and a table slot for the
// first function, and writes the module.
void WriteModule(wasm::WasmModuleBuilder* builder, wasm::ZoneBuffer* module,
                 ZoneVector<size_t>* code_offsets = nullptr);

// Slots are smaller than this, and addresses of code aren't.
constexpr Address kFirstCodeAddress = 0x100000;

// These load a module with {count} functions into consecutive slots and return
// the first, or 0. Each thread that has the module takes engine memory for it.
Address LoadForAllThreads(base::Vector<const uint8_t> module, size_t count);
// Only this thread, which is the isolate's, can call the functions. They have to
// be unloaded with UnloadWithCode().
Address LoadForIsolate(Isolate* isolate, base::Vector<const uint8_t> module,
                       size_t count);

// Unloads those slots when the Code object dies or the isolate goes away, as
// Managed<> does for the C++ objects that heap objects own. {size} is what the
// garbage collector counts the module as.
void UnloadWithCode(Isolate* isolate, IndirectHandle<Code> code, Address slot,
                    size_t count, size_t size);

// Fails if the isolate has functions that this thread can't call. So once it has
// any, an isolate can't move to another thread, as v8::Locker allows elsewhere.
void CheckThread(Isolate* isolate);

}  // namespace wasm_chunk
}  // namespace v8::internal

#endif  // V8_CODEGEN_WASM_CHUNK_H_
