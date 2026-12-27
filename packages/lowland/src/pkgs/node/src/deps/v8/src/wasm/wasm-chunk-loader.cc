// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "src/wasm/wasm-chunk-loader.h"

#include "src/base/memory.h"
#include "src/codegen/external-reference.h"
#include "src/codegen/wasm-chunk.h"
#include "src/execution/isolate.h"
#include "src/wasm/leb-helper.h"
#include "src/wasm/module-compiler.h"
#include "src/wasm/wasm-code-manager.h"
#include "src/wasm/wasm-code-pointer-table-inl.h"
#include "src/wasm/wasm-engine.h"
#include "src/wasm/wasm-result.h"

#if V8_HOST_ARCH_WASM32

#include <errno.h>
#include <string.h>
#include <sys/tmap.h>

namespace v8::internal::wasm {

namespace {

uint32_t* SlotOf(const WasmCode* code) {
  return reinterpret_cast<uint32_t*>(code->instruction_start());
}

// Copies the module out of a record, whose layout is in the header, and fills
// in what wasn't known when it was compiled.
base::OwnedVector<uint8_t> MakeModule(const WasmCode* code) {
  const uint8_t* instructions = code->instructions().begin();
  auto word = [](const uint8_t* at) {
    return base::ReadUnalignedValue<uint32_t>(reinterpret_cast<Address>(at));
  };
  const uint8_t* record = instructions + word(instructions + 4);
  uint32_t patch_count = word(record), size = word(record + 4);
  const uint8_t* patches = record + 8;
  base::OwnedVector<uint8_t> module =
      base::OwnedCopyOf(base::VectorOf(patches + 12 * patch_count, size));
  NativeModule* native_module = code->native_module();
  for (uint32_t i = 0; i < patch_count; ++i) {
    const uint8_t* patch = patches + 12 * i;
    uint32_t value = word(patch + 8);
    switch (static_cast<WasmCodePatch>(word(patch))) {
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
    LEBHelper::write_padded_i32v(module.begin() + word(patch + 4),
                                 static_cast<int32_t>(value));
  }
  return module;
}

void Load(WasmCode* code) {
  if (*SlotOf(code) != 0) return;
  Address slot = wasm_chunk::LoadForIsolate(Isolate::Current(),
                                            MakeModule(code).as_vector(), 1);
  if (slot == kNullAddress) {
    FATAL("can't load WebAssembly function %d", code->index());
  }
  *SlotOf(code) = static_cast<uint32_t>(slot);
}

}  // namespace

uint32_t LoadWasmCode(uint32_t* entry) {
  uint32_t address = base::AsAtomic32::Acquire_Load(entry);
  if (address < wasm_chunk::kFirstCodeAddress) return address;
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
        // V8 replaces functions that rely on an import once another instance
        // imports something else. Another isolate's thread may get to free the
        // old ones, and can't. The kernel does once the owner exits.
        CHECK(tunmap(reinterpret_cast<tmap_slot>(slot), 1, 0) == 0 ||
              errno == EPERM);
        *SlotOf(code) = 0;
      }
      break;
    default:
      break;
  }
}

}  // namespace v8::internal::wasm

#endif  // V8_HOST_ARCH_WASM32
