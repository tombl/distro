// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "src/wasm/wasm-chunk-loader.h"

#include <map>
#include <vector>

#include "src/base/memory.h"
#include "src/base/platform/elapsed-timer.h"
#include "src/codegen/external-reference.h"
#include "src/codegen/wasm-chunk.h"
#include "src/execution/isolate.h"
#include "src/wasm/leb-helper.h"
#include "src/wasm/module-compiler.h"
#include "src/wasm/wasm-code-manager.h"
#include "src/wasm/wasm-code-pointer-table-inl.h"
#include "src/wasm/wasm-constants.h"
#include "src/wasm/wasm-engine.h"
#include "src/wasm/wasm-opcodes.h"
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
base::OwnedVector<uint8_t> MakeModule(const WasmCode* code,
                                      uint32_t first_type = 0,
                                      uint32_t function = 0,
                                      uint32_t trap_function = 1) {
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
      case WasmCodePatch::kType:
        value += first_type;
        break;
      case WasmCodePatch::kFunction:
        value = value == 0 ? function : trap_function;
        break;
    }
    LEBHelper::write_padded_i32v(module.begin() + word(patch + 4),
                                 static_cast<int32_t>(value));
  }
  return module;
}

uint32_t ReadLeb(const uint8_t** at) {
  uint32_t value = 0;
  for (int shift = 0;; shift += 7) {
    uint8_t byte = *(*at)++;
    value |= (byte & 0x7f) << shift;
    if (byte < 0x80) return value;
  }
}
void WriteLeb(std::vector<uint8_t>* out, uint32_t value) {
  for (; value >= 0x80; value >>= 7) out->push_back(value | 0x80);
  out->push_back(value);
}

// Puts the functions of several modules together in one. Each has its function
// first, and maybe a second one that its traps call. All have the same imports.
std::vector<uint8_t> MakeModule(base::Vector<WasmCode* const> codes) {
  const uint32_t count = static_cast<uint32_t>(codes.size());
  std::vector<uint8_t> types, imports, functions, traps, bodies, trap_bodies;
  uint32_t type_count = 0, trap_count = 0;
  for (uint32_t i = 0; i < count; ++i) {
    base::OwnedVector<uint8_t> module =
        MakeModule(codes[i], type_count, i, count + trap_count);
    uint32_t first_type = type_count;
    const uint8_t* at = module.begin() + 8;
    while (at < module.end()) {
      uint8_t id = *at++;
      uint32_t size = ReadLeb(&at);
      const uint8_t* end = at + size;
      if (id == kImportSectionCode) {
        if (i == 0) imports.assign(at, end);
      } else if (id == kTypeSectionCode) {
        type_count += ReadLeb(&at);
        types.insert(types.end(), at, end);
      } else if (id == kFunctionSectionCode) {
        uint32_t n = ReadLeb(&at);
        WriteLeb(&functions, first_type + ReadLeb(&at));
        if (n == 2) {
          WriteLeb(&traps, first_type + ReadLeb(&at));
          ++trap_count;
        }
      } else if (id == kCodeSectionCode) {
        uint32_t n = ReadLeb(&at);
        const uint8_t* start = at;
        at += ReadLeb(&at);
        bodies.insert(bodies.end(), start, at);
        if (n == 2) trap_bodies.insert(trap_bodies.end(), at, end);
      }
      at = end;
    }
  }
  std::vector<uint8_t> out = {0, 'a', 's', 'm', 1, 0, 0, 0};
  auto section = [&](uint8_t id, std::initializer_list<uint32_t> head,
                     const std::vector<uint8_t>& a,
                     const std::vector<uint8_t>& b) {
    std::vector<uint8_t> start;
    for (uint32_t word : head) WriteLeb(&start, word);
    out.push_back(id);
    WriteLeb(&out, static_cast<uint32_t>(start.size() + a.size() + b.size()));
    out.insert(out.end(), start.begin(), start.end());
    out.insert(out.end(), a.begin(), a.end());
    out.insert(out.end(), b.begin(), b.end());
  };
  section(kTypeSectionCode, {type_count}, types, {});
  section(kImportSectionCode, {}, imports, {});
  section(kFunctionSectionCode, {count + trap_count}, functions, traps);
  std::vector<uint8_t> elements;
  for (uint32_t i = 0; i < count; ++i) WriteLeb(&elements, i);
  section(kElementSectionCode, {1, 0, kExprGlobalGet, 0, kExprEnd, count},
          elements, {});
  section(kCodeSectionCode, {count + trap_count}, bodies, trap_bodies);
  return out;
}

// The kernel only unmaps a module as a whole. So this has the first slot of
// those with several functions, how many there are, and how many are in use.
struct Group {
  size_t count, used;
};
thread_local std::map<uint32_t, Group> g_groups;

void Load(base::Vector<WasmCode* const> codes) {
  base::ElapsedTimer timer;
  timer.Start();
  std::vector<uint8_t> module = MakeModule(codes);
  Address slot = wasm_chunk::LoadForIsolate(
      Isolate::Current(), base::VectorOf(module), codes.size());
  if (slot == kNullAddress) {
    FATAL("can't load WebAssembly function %d", codes[0]->index());
  }
  if (codes.size() > 1) {
    g_groups[static_cast<uint32_t>(slot)] = {codes.size(), codes.size()};
  }
  for (WasmCode* code : codes) {
    *SlotOf(code) = static_cast<uint32_t>(slot++);
  }
  if (v8_flags.trace_wasm_batch) {
    PrintF("[wasm-batch: load %zu functions, %zu bytes, %d us]\n", codes.size(),
           module.size(), static_cast<int>(timer.Elapsed().InMicroseconds()));
  }
}

// Of this thread's isolate, those that are alone in their module.
thread_local std::vector<WasmCode*> g_single;

void Repack() {
  std::vector<uint32_t> old;
  for (WasmCode* code : g_single) old.push_back(*SlotOf(code));
  Load(base::VectorOf(g_single));
  for (size_t i = 0; i < old.size(); ++i) {
    WasmCode* code = g_single[i];
    uint32_t* entry = reinterpret_cast<uint32_t*>(
        ExternalReference::wasm_code_pointer_table().address() +
        code->native_module()->GetCodePointerHandle(code->index()).value() *
            WasmCodePointer::kWasmCodePointerTableEntrySize);
    base::AsAtomic32::Release_CompareAndSwap(entry, old[i], *SlotOf(code));
    CHECK_EQ(0, tunmap(reinterpret_cast<tmap_slot>(old[i]), 1, 0));
  }
  g_single.clear();
}

bool CompileFunction(NativeModule* native_module, uint32_t index) {
  if (native_module->HasCode(index)) return false;
  // Nothing here can collect garbage, so this doesn't need a frame.
  Isolate* isolate = Isolate::Current();
  bool success = CompileLazy(isolate, native_module, index);
  native_module->counter_updates()->Publish(isolate);
  CHECK(success);
  return true;
}

}  // namespace

uint32_t LoadWasmCode(uint32_t* entry) {
  uint32_t address = base::AsAtomic32::Acquire_Load(entry);
  if (address < wasm_chunk::kFirstCodeAddress) return address;
  WasmCodeRefScope code_ref_scope;
  WasmCode* code = GetWasmCodeManager()->LookupCode(nullptr, address);
  CHECK_NOT_NULL(code);
  std::vector<WasmCode*> batch;
  if (code->kind() == WasmCode::kJumpTable) {
    NativeModule* native_module = code->native_module();
    uint32_t index = native_module->GetFunctionIndexFromJumpTableSlot(address);
    bool first = CompileFunction(native_module, index);
    code = native_module->GetCode(index);
    size_t count = first ? v8_flags.wasm_batch : 0;
    for (uint32_t i = index; first && batch.size() < count - 1 &&
                             ++i < native_module->num_functions();) {
      if (CompileFunction(native_module, i)) {
        batch.push_back(native_module->GetCode(i));
      }
    }
  }
  if (v8_flags.trace_wasm_batch) {
    PrintF("[wasm-batch: call %d bytes]\n", code->instructions().length());
  }
  if (*SlotOf(code) == 0) {
    batch.insert(batch.begin(), code);
    Load(base::VectorOf(batch));
    if (v8_flags.wasm_repack && batch.size() == 1 &&
        code->kind() == WasmCode::kWasmFunction) {
      g_single.push_back(code);
      if (g_single.size() == static_cast<size_t>(v8_flags.wasm_repack)) {
        Repack();
      }
    }
  }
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
        std::erase(g_single, code);
        // V8 replaces functions that rely on an import once another instance
        // imports something else. Another isolate's thread may get to free the
        // old ones, and can't. The kernel does once the owner exits.
        *SlotOf(code) = 0;
        size_t count = 1;
        auto group = g_groups.upper_bound(slot);
        if (group != g_groups.begin() &&
            slot < (--group)->first + group->second.count) {
          if (--group->second.used > 0) break;
          slot = group->first;
          count = group->second.count;
          g_groups.erase(group);
        }
        CHECK(tunmap(reinterpret_cast<tmap_slot>(slot), count, 0) == 0 ||
              errno == EPERM || errno == EINVAL);
      }
      break;
    default:
      break;
  }
}

}  // namespace v8::internal::wasm

#endif  // V8_HOST_ARCH_WASM32
