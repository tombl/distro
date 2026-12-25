// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef V8_COMPILER_TURBOSHAFT_WASM_WRITER_H_
#define V8_COMPILER_TURBOSHAFT_WASM_WRITER_H_

#include "src/common/globals.h"
#include "src/handles/handles.h"
#include "src/objects/code-kind.h"

namespace v8::internal {
class Code;
class OptimizedCompilationInfo;
namespace compiler {
class CallDescriptor;
namespace turboshaft {

class PipelineData;

#if V8_HOST_ARCH_WASM32
inline bool WritesWasm(CodeKind kind) { return kind == CodeKind::TURBOFAN_JS; }
#else
inline bool WritesWasm(CodeKind kind) { return false; }
#endif

// Notes where the isolate's thread keeps its stack registers. Runs on that
// thread, before the function is written, which may happen on another.
void PrepareWasmFunction(OptimizedCompilationInfo* info);
// Writes the function as a WebAssembly module, in place of instruction
// selection, register allocation and code generation. Gives up on functions
// with operations that it doesn't know.
bool WriteWasmFunction(PipelineData* data, const CallDescriptor* descriptor);
// Loads the module and creates the Code object, which unloads it when it dies.
// Its instruction stream isn't code: it starts with the function's table slot,
// and after that only gives each call and each deoptimization a pc for the
// stack walker and the deoptimizer to look up.
MaybeIndirectHandle<Code> FinishWasmFunction(PipelineData* data);

}  // namespace turboshaft
}  // namespace compiler
}  // namespace v8::internal

#endif  // V8_COMPILER_TURBOSHAFT_WASM_WRITER_H_
