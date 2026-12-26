// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef V8_COMPILER_TURBOSHAFT_CPP_EMITTER_H_
#define V8_COMPILER_TURBOSHAFT_CPP_EMITTER_H_

namespace v8::internal {
class Isolate;
namespace compiler {
class CallDescriptor;
namespace turboshaft {
class PipelineData;

bool EmitsCppBuiltins();
void EmitCppBuiltin(PipelineData* data, const CallDescriptor* descriptor);
void WriteCppBuiltins(Isolate* isolate);

}  // namespace turboshaft
}  // namespace compiler
}  // namespace v8::internal

#endif  // V8_COMPILER_TURBOSHAFT_CPP_EMITTER_H_
