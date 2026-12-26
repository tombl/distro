// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "src/codegen/wasm-chunk.h"

#include <errno.h>
#include <string.h>

#include <memory>
#include <utility>

#include "src/execution/isolate.h"
#include "src/flags/flags.h"
#include "src/handles/global-handles-inl.h"
#include "src/objects/code.h"
#include "src/objects/managed.h"
#include "src/utils/utils.h"

#if V8_HOST_ARCH_WASM32

#include <sys/tmap.h>

// TODO(lowland): remove this once the build seed has musl's new header.
#ifndef TMAP_THREAD
#define TMAP_THREAD 8
#endif

#include "src/wasm/wasm-limits.h"
#include "src/wasm/wasm-module-builder.h"

namespace v8::internal::wasm_chunk {

void WriteModule(wasm::WasmModuleBuilder* builder, wasm::ZoneBuffer* module,
                 ZoneVector<size_t>* code_offsets) {
  constexpr base::Vector<const char> kEnv = base::StaticCharVector("env");
  builder->AddMemoryImport(base::StaticCharVector("memory"), 0,
                           wasm::kSpecMaxMemory32Pages, true, kEnv);
  uint32_t table = builder->AddTableImport(
      base::StaticCharVector("__indirect_function_table"), wasm::kWasmFuncRef,
      0, kEnv);
  uint32_t table_base = builder->AddGlobalImport(
      base::StaticCharVector("__table_base"), wasm::kWasmI32, false, kEnv);
  using Segment = wasm::WasmModuleBuilder::WasmElemSegment;
  Segment segment(builder->zone(), wasm::kWasmFuncRef, table,
                  wasm::WasmInitExpr::GlobalGet(table_base));
  segment.entries.emplace_back(Segment::Entry::kRefFuncEntry, 0);
  builder->AddElementSegment(std::move(segment));
  builder->WriteTo(module, code_offsets);
}

namespace {

Address Load(base::Vector<const uint8_t> module, size_t count, int flags) {
  tmap_slot slot =
      tmap(nullptr, count, flags, -1,
           static_cast<off_t>(reinterpret_cast<uintptr_t>(module.begin())),
           module.size(), 0);
  if (v8_flags.dump_wasm_chunks) {
    char name[32];
    snprintf(name, sizeof(name), "chunk-%d.wasm",
             static_cast<int>(reinterpret_cast<Address>(slot)));
    WriteBytes(name, module.begin(), static_cast<int>(module.size()));
  }
  if (slot == TMAP_FAILED) {
    if (v8_flags.trace_opt) PrintF("[wasm-chunk: tmap: %s]\n", strerror(errno));
    return kNullAddress;
  }
  // The kernel has more slots than this.
  CHECK_LT(reinterpret_cast<Address>(slot), kFirstCodeAddress);
  return reinterpret_cast<Address>(slot);
}

}  // namespace

Address LoadForAllThreads(base::Vector<const uint8_t> module, size_t count) {
  return Load(module, count, TMAP_NOWAIT);
}

Address LoadForIsolate(Isolate* isolate, base::Vector<const uint8_t> module,
                       size_t count) {
  CheckThread(isolate);
  isolate->set_wasm_chunk_thread_id(ThreadId::Current());
  return Load(module, count, TMAP_THREAD);
}

void CheckThread(Isolate* isolate) {
  ThreadId thread_id = isolate->wasm_chunk_thread_id();
  if (thread_id.IsValid() && thread_id != ThreadId::Current()) {
    FATAL("an isolate can't move to another thread once it has compiled code");
  }
}

void UnloadWithCode(Isolate* isolate, IndirectHandle<Code> code, Address slot,
                    size_t count, size_t size) {
  using Slots = std::pair<tmap_slot, size_t>;
  auto* destructor = new ManagedPtrDestructor(
      size, new Slots(reinterpret_cast<tmap_slot>(slot), count),
      [](void* data) {
        std::unique_ptr<Slots> slots(static_cast<Slots*>(data));
        CHECK_EQ(0, tunmap(slots->first, slots->second, 0));
      });
  destructor->external_memory_accounter_.Increase(
      reinterpret_cast<v8::Isolate*>(isolate), size);
  // A snapshot can't be made with a global handle to something that isn't part
  // of it, so there the module stays until the isolate goes away.
  if (!isolate->serializer_enabled()) {
    IndirectHandle<Object> handle = isolate->global_handles()->Create(*code);
    destructor->global_handle_location_ = handle.location();
    GlobalHandles::MakeWeak(destructor->global_handle_location_, destructor,
                            &ManagedObjectFinalizer,
                            v8::WeakCallbackType::kParameter);
  }
  isolate->RegisterManagedPtrDestructor(destructor);
}

}  // namespace v8::internal::wasm_chunk

#endif  // V8_HOST_ARCH_WASM32
