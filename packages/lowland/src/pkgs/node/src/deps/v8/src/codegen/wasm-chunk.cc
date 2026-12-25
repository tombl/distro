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

#if __has_include(<sys/tmap.h>)
#include <sys/tmap.h>
#else
// A C library without tmap(): nothing loads, and all code stays interpreted.
#define TMAP_NOWAIT 0
#define TMAP_FAILED (reinterpret_cast<tmap_slot>(-1))
typedef void (*tmap_slot)(void);
static tmap_slot tmap(tmap_slot, size_t, int, int, off_t, size_t, void*) {
  errno = ENOSYS;
  return TMAP_FAILED;
}
static int tunmap(tmap_slot, size_t) { return -1; }
#endif

namespace v8::internal::wasm_chunk {

void AppendU32(Bytes* out, uint32_t value) {
  do {
    uint8_t byte = value & 0x7f;
    value >>= 7;
    out->push_back(byte | (value ? 0x80 : 0));
  } while (value);
}

void AppendI64(Bytes* out, int64_t value) {
  for (;;) {
    uint8_t byte = value & 0x7f;
    value >>= 7;
    bool last = (value == 0 && !(byte & 0x40)) || (value == -1 && (byte & 0x40));
    out->push_back(byte | (last ? 0 : 0x80));
    if (last) return;
  }
}

void AppendSection(Bytes* out, uint8_t id, const Bytes& content) {
  out->push_back(id);
  AppendU32(out, static_cast<uint32_t>(content.size()));
  out->insert(out->end(), content.begin(), content.end());
}

Bytes MakeType(const Bytes& parameters, const Bytes& results) {
  Bytes type;
  type.reserve(parameters.size() + results.size() + 5);
  type.push_back(0x60);
  AppendU32(&type, static_cast<uint32_t>(parameters.size()));
  type.insert(type.end(), parameters.begin(), parameters.end());
  AppendU32(&type, static_cast<uint32_t>(results.size()));
  type.insert(type.end(), results.begin(), results.end());
  return type;
}

Bytes BuildModule(const std::vector<Bytes>& types,
                  std::vector<Function>* functions, uint32_t slots) {
  Bytes out = {0, 'a', 's', 'm', 1, 0, 0, 0};
  Bytes type_section;
  AppendU32(&type_section, static_cast<uint32_t>(types.size()));
  for (const Bytes& t : types) {
    type_section.insert(type_section.end(), t.begin(), t.end());
  }
  AppendSection(&out, 1, type_section);

  Bytes imports = {3};
  auto name = [&](const char* s) {
    AppendU32(&imports, static_cast<uint32_t>(strlen(s)));
    imports.insert(imports.end(), s, s + strlen(s));
  };
  name("env");
  name("memory");
  imports.insert(imports.end(), {2, 3, 0});
  AppendU32(&imports, 65536);
  name("env");
  name("__indirect_function_table");
  imports.insert(imports.end(), {1, 0x70, 0, 0});
  name("env");
  name("__table_base");
  imports.insert(imports.end(), {3, kI32, 0});
  AppendSection(&out, 2, imports);

  uint32_t count = static_cast<uint32_t>(functions->size());
  Bytes declarations;
  AppendU32(&declarations, count);
  for (const Function& f : *functions) AppendU32(&declarations, f.type);
  // At __table_base.
  Bytes elements = {1, 0, 0x23, 0, 0x0b};
  AppendU32(&elements, slots);
  for (uint32_t i = 0; i < slots; ++i) AppendU32(&elements, i);
  AppendSection(&out, 3, declarations);
  AppendSection(&out, 9, elements);

  Bytes code;
  AppendU32(&code, count);
  for (Function& f : *functions) {
    Bytes locals;
    // Runs of locals of the same type.
    std::vector<std::pair<uint32_t, uint8_t>> runs;
    for (uint8_t type : f.locals) {
      if (runs.empty() || runs.back().second != type) runs.push_back({0, type});
      ++runs.back().first;
    }
    AppendU32(&locals, static_cast<uint32_t>(runs.size()));
    for (auto [length, type] : runs) {
      AppendU32(&locals, length);
      locals.push_back(type);
    }
    AppendU32(&code, static_cast<uint32_t>(locals.size() + f.code.size() + 1));
    code.insert(code.end(), locals.begin(), locals.end());
    f.code_at = code.size();
    code.insert(code.end(), f.code.begin(), f.code.end());
    code.push_back(0x0b);
  }
  AppendSection(&out, 10, code);
  for (Function& f : *functions) f.code_at += out.size() - code.size();
  return out;
}

Address Load(const Bytes& module, size_t count) {
  tmap_slot slot =
      tmap(nullptr, count, TMAP_NOWAIT, -1,
           static_cast<off_t>(reinterpret_cast<uintptr_t>(module.data())),
           module.size(), 0);
  if (v8_flags.dump_wasm_chunks) {
    char name[32];
    snprintf(name, sizeof(name), "chunk-%d.wasm",
             static_cast<int>(reinterpret_cast<Address>(slot)));
    WriteBytes(name, module.data(), static_cast<int>(module.size()));
  }
  if (slot == TMAP_FAILED) {
    if (v8_flags.trace_opt) PrintF("[wasm-chunk: tmap: %s]\n", strerror(errno));
    return kNullAddress;
  }
  return reinterpret_cast<Address>(slot);
}

void UnloadWithCode(Isolate* isolate, IndirectHandle<Code> code, Address slot,
                    size_t count, size_t size) {
  using Slots = std::pair<tmap_slot, size_t>;
  auto* destructor = new ManagedPtrDestructor(
      size, new Slots(reinterpret_cast<tmap_slot>(slot), count),
      [](void* data) {
        std::unique_ptr<Slots> slots(static_cast<Slots*>(data));
        tunmap(slots->first, slots->second);
      });
  destructor->external_memory_accounter_.Increase(
      reinterpret_cast<v8::Isolate*>(isolate), size);
  IndirectHandle<Object> handle = isolate->global_handles()->Create(*code);
  destructor->global_handle_location_ = handle.location();
  GlobalHandles::MakeWeak(destructor->global_handle_location_, destructor,
                          &ManagedObjectFinalizer,
                          v8::WeakCallbackType::kParameter);
  isolate->RegisterManagedPtrDestructor(destructor);
}

}  // namespace v8::internal::wasm_chunk

#endif  // V8_HOST_ARCH_WASM32
