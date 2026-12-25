// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "src/wasm/wasm-chunk-loader.h"

#include "src/codegen/external-reference.h"
#include "src/codegen/wasm-chunk.h"
#include "src/execution/isolate.h"
#include "src/wasm/module-compiler.h"
#include "src/wasm/wasm-code-manager.h"
#include "src/wasm/wasm-code-pointer-table-inl.h"
#include "src/wasm/wasm-engine.h"
#include "src/wasm/wasm-result.h"

#if V8_HOST_ARCH_WASM32

#include <string.h>
#include <sys/tmap.h>

namespace v8::internal::wasm {

namespace {

using wasm_chunk::Bytes;

// Reads a record, whose layout is in the header.
class Reader {
 public:
  explicit Reader(const WasmCode* code)
      : start_(code->instructions().begin()), at_(start_ + Word(4)) {}
  uint32_t Next() {
    uint32_t value;
    memcpy(&value, at_, 4);
    at_ += 4;
    return value;
  }
  Bytes Take(size_t size) {
    Bytes bytes(at_, at_ + size);
    at_ += size;
    return bytes;
  }

 private:
  uint32_t Word(int offset) const {
    uint32_t value;
    memcpy(&value, start_ + offset, 4);
    return value;
  }
  const uint8_t* const start_;
  const uint8_t* at_;
};

uint32_t* SlotOf(const WasmCode* code) {
  return reinterpret_cast<uint32_t*>(code->instruction_start());
}

Bytes MakeModule(const WasmCode* code) {
  Reader reader(code);
  uint32_t type_count = reader.Next(), patch_count = reader.Next(),
           locals_size = reader.Next(), size = reader.Next(),
           trap_size = reader.Next(), trap_type = reader.Next();
  std::vector<Bytes> types(type_count);
  for (Bytes& type : types) type = reader.Take(reader.Next());
  std::vector<uint32_t> patches(3 * patch_count);
  for (uint32_t& word : patches) word = reader.Next();
  // The first type is the function's own.
  std::vector<wasm_chunk::Function> functions = {
      {0, reader.Take(locals_size), reader.Take(size)}};
  if (trap_size) functions.push_back({trap_type, {}, reader.Take(trap_size)});
  NativeModule* native_module = code->native_module();
  for (uint32_t i = 0; i < patches.size(); i += 3) {
    uint32_t position = patches[i + 1], value = patches[i + 2];
    switch (static_cast<WasmCodePatch>(patches[i])) {
      case WasmCodePatch::kPc:
        value += static_cast<uint32_t>(code->instruction_start());
        break;
      case WasmCodePatch::kEntry:
        value = static_cast<uint32_t>(
            ExternalReference::wasm_code_pointer_table().address() +
            native_module->GetCodePointerHandle(value).value() *
                WasmCodePointer::kWasmCodePointerTableEntrySize);
        break;
      case WasmCodePatch::kPointer:
        value = native_module->GetCodePointerHandle(value).value();
        break;
    }
    // A padded LEB128 of a signed number.
    uint8_t* at = position < size ? &functions[0].code[position]
                                  : &functions[1].code[position - size];
    int32_t rest = static_cast<int32_t>(value);
    for (int b = 0; b < 5; ++b) {
      at[b] = (rest & 0x7f) | (b < 4 ? 0x80 : 0);
      rest >>= 7;
    }
  }
  return wasm_chunk::BuildModule(types, &functions);
}

void Load(WasmCode* code) {
  static base::LazyMutex mutex = LAZY_MUTEX_INITIALIZER;
  base::MutexGuard guard(mutex.Pointer());
  if (base::AsAtomic32::Acquire_Load(SlotOf(code)) != 0) return;
  Address slot = wasm_chunk::Load(MakeModule(code), 1);
  if (slot == kNullAddress) {
    FATAL("can't load WebAssembly function %d", code->index());
  }
  base::AsAtomic32::Release_Store(SlotOf(code), static_cast<uint32_t>(slot));
}

}  // namespace

uint32_t LoadWasmCode(uint32_t* entry) {
  uint32_t address = base::AsAtomic32::Acquire_Load(entry);
  if (address < kFirstUnloadedCodeAddress) return address;
  WasmCodeRefScope code_ref_scope;
  WasmCode* code = GetWasmCodeManager()->LookupCode(nullptr, address);
  CHECK_NOT_NULL(code);
  if (code->kind() == WasmCode::kJumpTable) {
    NativeModule* native_module = code->native_module();
    uint32_t index = native_module->GetFunctionIndexFromJumpTableSlot(address);
    if (!native_module->HasCode(index)) {
      // Nothing here can collect garbage, so this doesn't need a frame.
      Isolate* isolate = Isolate::Current();
      bool success = CompileLazy(isolate, native_module, index);
      native_module->counter_updates()->Publish(isolate);
      CHECK(success);
    }
    code = native_module->GetCode(index);
  }
  Load(code);
  uint32_t slot = *SlotOf(code);
  // Unless there is another version of the function by now.
  base::AsAtomic32::Release_CompareAndSwap(
      entry, static_cast<uint32_t>(code->instruction_start()), slot);
  return slot;
}

Address ThrowCantCompile(int, Address*, Isolate* isolate) {
  HandleScope scope(isolate);
  ErrorThrower thrower(isolate, "WebAssembly");
  thrower.RuntimeError("function is too large or uses an unsupported feature");
  return isolate->Throw(*thrower.Reify()).ptr();
}

void UnloadWasmCode(WasmCode* code) {
  switch (code->kind()) {
    case WasmCode::kWasmFunction:
    case WasmCode::kWasmToJsWrapper:
      if (uint32_t slot = *SlotOf(code)) {
        tunmap(reinterpret_cast<tmap_slot>(slot), 1);
      }
      break;
    default:
      break;
  }
}

}  // namespace v8::internal::wasm

#else

namespace v8::internal::wasm {
uint32_t LoadWasmCode(uint32_t*) { UNREACHABLE(); }
Address ThrowCantCompile(int, Address*, Isolate*) { UNREACHABLE(); }
void UnloadWasmCode(WasmCode*) { UNREACHABLE(); }
}  // namespace v8::internal::wasm

#endif  // V8_HOST_ARCH_WASM32
