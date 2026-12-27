// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Writes the graph of an optimized function as a WebAssembly module. It follows
// the conventions of the builtins that cpp-emitter.cc writes: see
// src/builtins/cpp/README.md.

#include "src/compiler/turboshaft/wasm-writer.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <map>
#include <memory>
#include <set>
#include <string>
#include <vector>

#include "src/builtins/cpp/cpp-builtins.h"
#include "src/codegen/assembler-inl.h"
#include "src/codegen/interface-descriptors-inl.h"
#include "src/codegen/macro-assembler.h"
#include "src/codegen/optimized-compilation-info.h"
#include "src/codegen/safepoint-table.h"
#include "src/codegen/wasm-chunk.h"
#include "src/compiler/linkage.h"
#include "src/compiler/turboshaft/deopt-data.h"
#include "src/compiler/turboshaft/graph.h"
#include "src/compiler/turboshaft/operations.h"
#include "src/compiler/turboshaft/phase.h"
#include "src/deoptimizer/deoptimizer.h"
#include "src/deoptimizer/frame-translation-builder.h"
#include "src/execution/isolate.h"
#include "src/objects/deoptimization-data-inl.h"
#include "src/roots/roots-inl.h"

#if V8_HOST_ARCH_WASM32

#include "src/codegen/source-position-table.h"
#include "src/wasm/function-compiler.h"
#include "src/wasm/wasm-chunk-loader.h"
#include "src/wasm/wasm-engine.h"
#include "src/wasm/wasm-module-builder.h"
#include "src/wasm/wasm-objects.h"
#include "src/wasm/wasm-opcodes.h"

// From src/builtins/cpp/prelude.h. mksnapshot doesn't have these.
#define WEAK __attribute__((weak))
extern WEAK __thread uint32_t v8_fp;
extern WEAK __thread uint32_t v8_root;
WEAK bool v8_handles(uint32_t fp);
WEAK uint32_t v8_take_exception();
extern "C" {
WEAK uint32_t v8_get_native_sp();
WEAK void v8_set_native_sp(uint32_t sp);
}
WEAK void v8_barrier(uint32_t object, uint32_t slot, uint32_t value);
WEAK void v8_ephemeron_barrier(uint32_t object, uint32_t slot, uint32_t value);
WEAK uint32_t v8_js_truncate_slow(double x);
WEAK uint32_t v8_deoptimize(uint32_t kind, uint32_t from, uint32_t r0,
                            uint32_t r1);
WEAK double v8_f64_mod(double a, double b);
WEAK double v8_f64_pow(double a, double b);
WEAK double v8_f64_atan2(double a, double b);
#define FOR_EACH_LIBM(V)                                                 \
  V(Log)                                                                 \
  V(Log2) V(Log10) V(Log1p) V(Expm1) V(Exp) V(Sin) V(Cos) V(Tan) V(Asin) \
      V(Acos) V(Atan) V(Sinh) V(Cosh) V(Tanh) V(Asinh) V(Acosh) V(Atanh) \
          V(Cbrt)
#define V(name) WEAK double v8_f64_##name(double x);
FOR_EACH_LIBM(V)
#undef V
#undef WEAK

namespace v8::internal::compiler::turboshaft {

namespace {

using wasm::FunctionSig;
using wasm::kWasmF32;
using wasm::kWasmF64;
using wasm::kWasmI32;
using wasm::kWasmI64;
using wasm::kWasmS128;
using wasm::ValueType;
using wasm::ValueTypeCode;
using enum wasm::ValueTypeCode;
using enum wasm::WasmOpcode;
using wasm::WasmOpcode;

// MemoryChunk::FlagsOffset(), which only the assemblers can use.
constexpr uint32_t kMemoryChunkFlagsOffset = 0;

// The layout of a Code object's instruction stream.
constexpr int kCallPcs = 8;
constexpr int kPcSize = kInstrSize;

struct Exit {
  int translation;
  BytecodeOffset bailout;
  DeoptimizeReason reason;
  int call;  // -1 for eager deoptimization.
};

// An address in the Code object, which the code needs and only the finished
// object has.
struct Patch {
  // The last two are only in WebAssembly functions: the entry of a function in
  // the code pointer table, and its index there.
  enum Kind {
    kCall,
    kEager,
    kLazy,
    kConstant,
    kEntry,
    kPointer,
    kType,
    kFunction
  } kind;
  size_t position;  // In the function, and in the module once that is written.
  int index;
  uint32_t function = 0;  // Of the module.
};

struct WasmFunction : OptimizedCompilationInfo::WasmFunctionBase {
  explicit WasmFunction(Zone* zone) : module(zone), translations(zone) {}
  wasm::ZoneBuffer module;
  std::vector<Patch> patches;
  FrameTranslationBuilder translations;
  std::vector<DeoptimizationLiteral> literals;
  std::vector<IndirectHandle<TrustedObject>> protected_literals;
  int inlined_functions = 0;
  std::vector<Exit> eager, lazy;
  int calls = 0;
  int stack_slots = 0;
  int parameters = 0;
  // The heap objects that the code uses. It loads them from the constant pool
  // of the Code object, where the garbage collector finds and updates them. One
  // without a handle is a number, to be allocated.
  struct Constant {
    IndirectHandle<HeapObject> object;
    double number;
  };
  std::vector<Constant> constants;
  // Of the calls in a function that threads share.
  std::vector<SourcePosition> positions;
};

// Code that threads share gets this address from its caller, since each thread
// has its own stack registers. They are at the same distances in all threads.
uint32_t ThreadRegisters() {
  return static_cast<uint32_t>(std::min(
      {reinterpret_cast<uintptr_t>(&v8_sp), reinterpret_cast<uintptr_t>(&v8_fp),
       reinterpret_cast<uintptr_t>(&v8_root)}));
}
uint32_t ThreadOffset(uint32_t* thread_register) {
  return static_cast<uint32_t>(reinterpret_cast<uintptr_t>(thread_register)) -
         ThreadRegisters();
}

bool IsPlainC(const CallDescriptor* d) {
  return d->IsCFunctionCall() && (d->flags() & CallDescriptor::kNoAllocate);
}
bool IsStackInput(const CallDescriptor* d, size_t input) {
  return d->GetInputLocation(input).IsCallerFrameSlot() && !IsPlainC(d);
}
int StackSlot(const CallDescriptor* d, size_t input) {
  return -d->GetInputLocation(input).AsCallerFrameSlot() - 1;
}
// Import wrappers have a last parameter that they don't use and callers don't
// pass.
uint32_t WasmParameterCount(const CallDescriptor* d) {
  bool callable = d->IsWasmImportWrapper() || d->IsWasmCapiFunction();
  return static_cast<uint32_t>(d->ParameterCount()) - callable;
}

int StackParameterCount(const CallDescriptor* d) {
  int count = 0;
  for (size_t i = 1; i < d->InputCount(); ++i) {
    if (IsStackInput(d, i)) count = std::max(count, StackSlot(d, i) + 1);
  }
  return count;
}

ValueType TypeOf(MachineRepresentation rep) {
  switch (rep) {
    case MachineRepresentation::kSimd128:
      return kWasmS128;
    case MachineRepresentation::kWord64:
      return kWasmI64;
    case MachineRepresentation::kFloat32:
      return kWasmF32;
    case MachineRepresentation::kFloat64:
      return kWasmF64;
    default:
      return kWasmI32;
  }
}
ValueType TypeOf(RegisterRepresentation rep) {
  switch (rep.value()) {
    case RegisterRepresentation::Enum::kSimd128:
      return kWasmS128;
    case RegisterRepresentation::Enum::kWord64:
      return kWasmI64;
    case RegisterRepresentation::Enum::kFloat32:
      return kWasmF32;
    case RegisterRepresentation::Enum::kFloat64:
      return kWasmF64;
    default:
      return kWasmI32;
  }
}

class WasmWriter {
 public:
  WasmWriter(PipelineData* data, const CallDescriptor* descriptor)
      : info_(data->info()),
        isolate_(data->isolate()),
        graph_(data->graph()),
        descriptor_(descriptor),
        function_(new WasmFunction(data->info()->zone())) {
    CodeKind kind = info_->code_kind();
    js_linkage_ = kind == CodeKind::TURBOFAN_JS;
    shared_ = !js_linkage_ && kind != CodeKind::JS_TO_WASM_FUNCTION;
    raw_base_ = (js_linkage_ ? StandardFrameConstants::kArgCOffset
                 : shared_   ? WasmFrameConstants::kWasmInstanceDataOffset
                           : CommonFrameConstants::kContextOrFrameTypeOffset) -
                kSystemPointerSize;
    AddFunction();
  }

  std::unique_ptr<WasmFunction> Write() {
    DefineFunctionLiterals();
    CollectVariables();
    if (!failed_) FindFolds();
    if (!failed_) ComputeLiveness();
    if (!failed_) AssignLocals();
    if (!failed_ && v8_flags.turbo_verify_allocation) VerifyLocals();
    if (!failed_) LayOutFrame();
    if (!failed_) {
      EmitPrologue();
      EmitTree(graph_.StartBlock());
      out_->Emit(kExprUnreachable);
      out_->Emit(kExprEnd);
    }
    if (failed_) {
      if (v8_flags.trace_opt || v8_flags.trace_deopt) {
        PrintF("[wasm-writer: giving up on %s: %s]\n",
               info_->GetDebugName().get(), why_.c_str());
      }
      if (info_->code_kind() == CodeKind::WASM_FUNCTION) {
        WriteThrowingFunction();
        return std::move(function_);
      }
      return nullptr;
    }
    WriteModule();
    return std::move(function_);
  }

 private:
  struct Variable {
    RegisterRepresentation rep;
    uint32_t local;  // Several variables can have the same one.
  };
  static constexpr uint32_t kNoLocal = ~0u;

  void Fail(const std::string& why) {
    if (!failed_) why_ = why;
    failed_ = true;
  }

  // --- Instructions ----------------------------------------------------------

  // The {n}th opcode of a group.
  static constexpr WasmOpcode Plus(WasmOpcode group, int n) {
    return static_cast<WasmOpcode>(group + n);
  }
  void PatchedConst(Patch::Kind kind, int index) {
    function_->patches.push_back(
        {kind, out_->GetPosition() + 1, index, out_->func_index()});
    static constexpr uint8_t kPlaceholder[wasm::kPaddedVarInt32Size] = {};
    out_->Emit(kExprI32Const);
    out_->EmitCode(kPlaceholder, wasm::kPaddedVarInt32Size);
  }
  // An index that changes when functions are put together in one module.
  void PatchedIndex(WasmOpcode opcode, Patch::Kind kind, uint32_t index) {
    if (!shared_) return out_->EmitWithU32V(opcode, index);
    function_->patches.push_back({kind, out_->GetPosition() + 1,
                                  static_cast<int>(index), out_->func_index()});
    static constexpr uint8_t kPlaceholder[wasm::kPaddedVarInt32Size] = {};
    out_->Emit(opcode);
    out_->EmitCode(kPlaceholder, wasm::kPaddedVarInt32Size);
  }
  void Memory(WasmOpcode opcode, uint32_t align, uint32_t offset) {
    if (opcode > 0xff) {
      out_->EmitWithPrefix(opcode);
      out_->EmitU32V(align);
    } else {
      out_->EmitWithU32V(opcode, align);
    }
    out_->EmitU32V(offset);
  }
  void Load32(uint32_t offset) { Memory(kExprI32LoadMem, 2, offset); }
  void Store32(uint32_t offset) { Memory(kExprI32StoreMem, 2, offset); }

  uint32_t AcquireTemp(ValueType type) {
    std::vector<uint32_t>& free = free_temps_[type.value_type_code()];
    if (free.empty()) return out_->AddLocal(type);
    uint32_t local = free.back();
    free.pop_back();
    return local;
  }
  void ReleaseTemp(ValueType type, uint32_t local) {
    free_temps_[type.value_type_code()].push_back(local);
  }

  const FunctionSig* Signature(std::initializer_list<ValueType> returns,
                               std::initializer_list<ValueType> parameters) {
    return FunctionSig::Build(info_->zone(), returns, parameters);
  }
  void CallSlot(uint32_t slot, const FunctionSig* type) {
    out_->EmitI32Const(slot);
    CallIndirect(type);
  }
  void CallIndirect(const FunctionSig* type, bool tail = false) {
    PatchedIndex(tail ? kExprReturnCallIndirect : kExprCallIndirect,
                 Patch::kType, module_->AddSignature(type, true).index);
    out_->EmitU32V(0);
  }

  // The base of the addresses below. JavaScript functions belong to a thread.
  void ThreadBase() {
    if (shared_) {
      out_->EmitGetLocal(0);
    } else {
      out_->EmitI32Const(0);
    }
  }
  uint32_t SpAddress() const {
    return shared_ ? ThreadOffset(&v8_sp) : info_->wasm().sp_address;
  }
  uint32_t FpAddress() const {
    return shared_ ? ThreadOffset(&v8_fp) : info_->wasm().fp_address;
  }
  void PushRoot() {
    if (shared_) {
      out_->EmitGetLocal(0);
      Load32(ThreadOffset(&v8_root));
    } else {
      out_->EmitI32Const(static_cast<int32_t>(isolate_->isolate_root()));
    }
  }

  // --- Values ----------------------------------------------------------------

  base::Vector<const RegisterRepresentation> Outputs(const Operation& op) {
    if (const CallOp* call = op.TryCast<CallOp>()) return call->results_rep();
    if (op.Is<MakeTupleOp>() || op.Is<ProjectionOp>() ||
        op.Is<DidntThrowOp>() || op.Is<ConstantOp>()) {
      return {};
    }
    return op.outputs_rep();
  }

  void CollectVariables() {
    uint32_t ids = graph_.op_id_count();
    first_variable_.assign(ids, -1);
    uses_.assign(ids, 0);
    folded_.assign(ids, false);
    // JavaScript can stay in the interpreter; WebAssembly has nothing else.
    if (ids > 60000 && !shared_) return Fail("too big");
    for (const Block& block : graph_.blocks()) {
      for (const Operation& op : graph_.operations(block)) {
        auto reps = Outputs(op);
        for (size_t i = 0; i < reps.size(); ++i) {
          if (i == 0) {
            first_variable_[graph_.Index(op).id()] =
                static_cast<int>(variables_.size());
          }
          if (reps[i] != RegisterRepresentation::Tagged() &&
              reps[i] != RegisterRepresentation::Word32() &&
              reps[i] != RegisterRepresentation::Word64() &&
              reps[i] != RegisterRepresentation::Float32() &&
              reps[i] != RegisterRepresentation::Float64() &&
              reps[i] != RegisterRepresentation::Simd128()) {
            return Fail(std::string("representation of ") + op.ToString());
          }
          variables_.push_back({reps[i], kNoLocal});
        }
      }
    }
  }

  // The operation and output that a projection or tuple stands for.
  std::pair<OpIndex, int> Resolve(OpIndex index, int output = 0) const {
    for (;;) {
      const Operation& op = graph_.Get(index);
      if (const ProjectionOp* p = op.TryCast<ProjectionOp>()) {
        index = p->input();
        output = p->index;
      } else if (const MakeTupleOp* t = op.TryCast<MakeTupleOp>()) {
        index = t->input(output);
        output = 0;
      } else if (const DidntThrowOp* d = op.TryCast<DidntThrowOp>()) {
        index = d->throwing_operation();
      } else {
        return {index, output};
      }
    }
  }
  int VariableOf(OpIndex index) const {
    auto [op, output] = Resolve(index);
    int first = first_variable_[op.id()];
    return first < 0 ? -1 : first + output;
  }
  const ConstantOp* AsConstant(OpIndex index) const {
    return graph_.Get(Resolve(index).first).TryCast<ConstantOp>();
  }

  // --- Folding ---------------------------------------------------------------

  // An operation with one use is written where it is used, if that is in the
  // same block and nothing in between could change its value.
  static bool IsPure(const Operation& op) {
    switch (op.opcode) {
      case Opcode::kWordBinop:
      case Opcode::kFloatBinop:
      case Opcode::kFloatUnary:
      case Opcode::kShift:
      case Opcode::kWordUnary:
      case Opcode::kComparison:
      case Opcode::kChange:
      case Opcode::kTaggedBitcast:
      case Opcode::kSelect:
      case Opcode::kBitcastWord32PairToFloat64:
      case Opcode::kSimd128Constant:
      case Opcode::kSimd128Binop:
      case Opcode::kSimd128Unary:
      case Opcode::kSimd128Shift:
      case Opcode::kSimd128Test:
      case Opcode::kSimd128Splat:
      case Opcode::kSimd128Ternary:
      case Opcode::kSimd128ExtractLane:
      case Opcode::kSimd128ReplaceLane:
      case Opcode::kSimd128Shuffle:
        return true;
      case Opcode::kLoad:
        return !op.Cast<LoadOp>().kind.is_atomic;
      default:
        return false;
    }
  }
  static bool Writes(const Operation& op) {
    return op.Is<StoreOp>() || op.Is<CallOp>() || op.Is<AtomicRMWOp>() ||
           op.Is<Simd128LaneMemoryOp>() || op.Is<AtomicWord32PairOp>() ||
           op.Is<MemoryBarrierOp>();
  }
  static bool IsAlias(const Operation& op) {
    return op.Is<ProjectionOp>() || op.Is<MakeTupleOp>() ||
           op.Is<DidntThrowOp>();
  }

  void FindFolds() {
    std::vector<uint32_t> user(graph_.op_id_count(), 0);
    for (const Block& block : graph_.blocks()) {
      for (const Operation& op : graph_.operations(block)) {
        if (IsAlias(op) || op.Is<CheckExceptionOp>()) continue;
        bool pinned = op.Is<FrameStateOp>() || op.Is<PhiOp>();
        for (OpIndex input : op.inputs()) {
          uint32_t id = Resolve(input).first.id();
          uses_[id] += pinned ? 2 : 1;
          user[id] = graph_.Index(op).id();
        }
      }
    }
    // Where each operation is written, and the writes and calls before it.
    struct Place {
      int position = -1, block = -1, writes, calls;
    };
    std::vector<Place> places(graph_.op_id_count());
    int position = 0, writes = 0, calls = 0;
    for (const Block& block : graph_.blocks()) {
      for (const Operation& op : graph_.operations(block)) {
        places[graph_.Index(op).id()] = {
            position++, static_cast<int>(block.index().id()), writes, calls};
        writes += Writes(op);
        calls += op.Is<CallOp>();
      }
      for (const Operation& op : base::Reversed(graph_.operations(block))) {
        uint32_t id = graph_.Index(op).id();
        if (uses_[id] != 1 || !IsPure(op)) continue;
        Place& place = places[id];
        const Place& at = places[user[id]];
        // What the user itself does comes after it reads its inputs.
        if (at.block != place.block || at.position <= place.position ||
            at.calls != place.calls ||
            (op.Is<LoadOp>() && at.writes != place.writes)) {
          continue;
        }
        folded_[id] = true;
        place = at;
      }
    }
  }

  bool IsUnused(const Operation& op) const {
    return (IsPure(op) || op.Is<PhiOp>() || op.Is<ParameterOp>()) &&
           uses_[graph_.Index(op).id()] == 0;
  }

  // --- Liveness --------------------------------------------------------------

  // The variables that are read where an input is used.
  template <typename F>
  void ForEachVariable(OpIndex input, const F& f) const {
    OpIndex index = Resolve(input).first;
    const Operation& op = graph_.Get(index);
    if (const FrameStateOp* state = op.TryCast<FrameStateOp>()) {
      if (state->inlined) ForEachVariable(state->parent_frame_state(), f);
      for (OpIndex i : state->state_values()) ForEachVariable(i, f);
    } else if (folded_[index.id()]) {
      for (OpIndex i : op.inputs()) ForEachVariable(i, f);
    } else if (int v = VariableOf(input); v >= 0) {
      f(v);
    }
  }
  // Whether an operation is written where it is, and so reads its inputs there.
  bool IsWritten(const Operation& op) const {
    return !folded_[graph_.Index(op).id()] && !op.Is<FrameStateOp>() &&
           !op.Is<CheckExceptionOp>() && !IsAlias(op) && !IsUnused(op);
  }
  template <typename F>
  void ForEachInputVariable(const Operation& op, const F& f) const {
    for (OpIndex input : op.inputs()) ForEachVariable(input, f);
  }
  template <typename F>
  void ForEachOutputVariable(const Operation& op, const F& f) {
    int first = first_variable_[graph_.Index(op).id()];
    if (first < 0) return;
    for (size_t i = 0; i < Outputs(op).size(); ++i) {
      f(first + static_cast<int>(i));
    }
  }
  // Phis are set together at the end of each predecessor, after reading all
  // their inputs.
  template <typename F>
  void ForEachPhi(const Block& block, const F& f) const {
    for (const Operation& op : graph_.operations(block)) {
      const PhiOp* phi = op.TryCast<PhiOp>();
      if (phi && !IsUnused(op)) f(*phi, first_variable_[graph_.Index(op).id()]);
    }
  }
  bool IsTagged(int v) const {
    return variables_[v].rep == RegisterRepresentation::Tagged();
  }

  // Finds the variables that are live at the start of each block. One is live
  // from each of its uses back to its definition, which dominates them.
  void ComputeLiveness() {
    std::vector<int> definition(variables_.size(), -1);
    std::vector<std::vector<int>> used_in(variables_.size());
    auto use = [&](OpIndex input, int block) {
      ForEachVariable(input, [&](int v) {
        std::vector<int>& blocks = used_in[v];
        if (blocks.empty() || blocks.back() != block) blocks.push_back(block);
      });
    };
    for (const Block& block : graph_.blocks()) {
      const int id = block.index().id();
      for (const Operation& op : graph_.operations(block)) {
        // The prologue sets those of on-stack replacement.
        if (!IsWritten(op) || op.Is<OsrValueOp>()) continue;
        ForEachOutputVariable(op, [&](int v) { definition[v] = id; });
        if (const PhiOp* phi = op.TryCast<PhiOp>()) {
          int i = 0;
          for (const Block* p : block.Predecessors()) {
            use(phi->input(i++), p->index().id());
          }
        } else {
          for (OpIndex input : op.inputs()) use(input, id);
        }
      }
    }
    live_in_.resize(graph_.block_count());
    std::vector<int> reached(graph_.block_count(), -1), work;
    for (int v = 0; v < static_cast<int>(variables_.size()); ++v) {
      auto visit = [&](int block) {
        if (block == definition[v] || reached[block] == v) return;
        reached[block] = v;
        live_in_[block].push_back(v);
        work.push_back(block);
      };
      for (int block : used_in[v]) visit(block);
      while (!work.empty()) {
        const Block& block = graph_.Get(BlockIndex(work.back()));
        work.pop_back();
        for (const Block* p : block.PredecessorsIterable()) {
          visit(p->index().id());
        }
      }
    }
  }
  template <typename F>
  void ForEachLiveOut(const Block& block, const F& f) const {
    for (const Block* s : SuccessorBlocks(block, graph_)) {
      for (int v : live_in_[s->index().id()]) f(v);
      int predecessor = s->GetPredecessorIndex(&block);
      ForEachPhi(*s, [&](const PhiOp& phi, int) {
        ForEachVariable(phi.input(predecessor), f);
      });
    }
  }

  // --- Locals ----------------------------------------------------------------

  // Engines take time and memory for every local at every merge, so variables
  // share them unless one is live where the other is defined. Definitions
  // dominate uses, and dominators come first. So all that is live when a
  // variable gets its local has one already, and there are no more locals of a
  // type than variables of it that are live at once.
  void AssignLocals() {
    std::map<ValueTypeCode, std::vector<uint32_t>> locals;
    std::vector<int> holder;  // The variable in each local, or -1.
    std::vector<int> hints(variables_.size(), -1);  // Would save a copy.
    auto define = [&](int v) {
      ValueType type = TypeOf(variables_[v].rep);
      uint32_t local = hints[v] < 0 ? kNoLocal : variables_[hints[v]].local;
      if (local == kNoLocal || holder[local] >= 0) {
        std::vector<uint32_t>& all = locals[type.value_type_code()];
        auto free = std::find_if(all.begin(), all.end(),
                                 [&](uint32_t l) { return holder[l] < 0; });
        if (free == all.end()) free = all.insert(free, out_->AddLocal(type));
        local = *free;
        if (local >= holder.size()) holder.resize(local + 1, -1);
      }
      variables_[v].local = local;
      holder[local] = v;
    };

    for (const Block& block : graph_.blocks()) {
      for (const Operation& op : graph_.operations(block)) {
        if (op.Is<OsrValueOp>()) ForEachOutputVariable(op, define);
      }
    }
    // The position of the last use of each variable in the current block.
    std::vector<int> last_use(variables_.size(), -1);
    int position = 0;
    for (const Block& block : graph_.blocks()) {
      int end = position;
      for (const Operation& op : graph_.operations(block)) {
        ++end;
        if (!IsWritten(op) || op.Is<PhiOp>()) continue;
        ForEachInputVariable(op, [&](int v) { last_use[v] = end; });
      }
      ++end;
      ForEachLiveOut(block, [&](int v) { last_use[v] = end; });

      std::fill(holder.begin(), holder.end(), -1);
      for (int v : live_in_[block.index().id()]) {
        holder[variables_[v].local] = v;
      }
      ForEachPhi(block, [&](const PhiOp& phi, int v) {
        int i = 0;
        for (const Block* predecessor : block.Predecessors()) {
          int from = VariableOf(phi.input(i++));
          if (from < 0) continue;
          if (IsBackedge(*predecessor, block)) {
            hints[from] = v;
          } else {
            hints[v] = from;
          }
        }
        define(v);
      });
      for (const Operation& op : graph_.operations(block)) {
        ++position;
        if (!IsWritten(op) || op.Is<PhiOp>() || op.Is<OsrValueOp>()) continue;
        auto release = [&](int v) {
          if (last_use[v] <= position + v8_flags.wasm_break_locals) {
            holder[variables_[v].local] = -1;
          }
        };
        // Only these read all their inputs before they set their output.
        if (IsPure(op)) ForEachInputVariable(op, release);
        ForEachOutputVariable(op, define);
        if (!IsPure(op)) ForEachInputVariable(op, release);
        ForEachOutputVariable(op, release);
        if (const CallOp* call = op.TryCast<CallOp>()) {
          FindSpills(*call, holder);
        }
      }
      position = end;
    }
  }

  // Tagged variables have to be in the frame during calls: those that are live
  // afterwards, and those that only the deoptimizer reads.
  void FindSpills(const CallOp& call, const std::vector<int>& holder) {
    int first = first_variable_[graph_.Index(call).id()];
    int end = first + static_cast<int>(call.results_rep().size());
    std::vector<int>& reload = reloads_[&call];
    for (int v : holder) {
      if (v >= 0 && IsTagged(v) && (v < first || v >= end)) reload.push_back(v);
    }
    if (!call.HasFrameState()) return;
    std::set<int> extra;
    ForEachVariable(call.frame_state().value(), [&](int v) {
      if (IsTagged(v) && holder[variables_[v].local] != v) extra.insert(v);
    });
    spill_only_[&call].assign(extra.begin(), extra.end());
  }

  // Follows which variable each local holds, without looking at what is live,
  // and checks that this is the one that every use wants.
  void VerifyLocals() {
    using State = std::vector<int>;
    std::vector<State> states(graph_.block_count());
    auto local = [&](int v) { return variables_[v].local; };
    size_t locals = 0;
    for (const Variable& v : variables_) {
      if (v.local != kNoLocal) locals = std::max<size_t>(locals, v.local + 1);
    }
    states[0].resize(locals, -1);
    for (const Block& block : graph_.blocks()) {
      for (const Operation& op : graph_.operations(block)) {
        if (!op.Is<OsrValueOp>()) continue;
        ForEachOutputVariable(op, [&](int v) { states[0][local(v)] = v; });
      }
    }
    for (bool changed = true, last = false; !last;) {
      last = !changed;
      changed = false;
      for (const Block& block : graph_.blocks()) {
        State state = states[block.index().id()];
        if (state.empty()) continue;  // Not reached yet.
        auto read = [&](int v) { CHECK(!last || state[local(v)] == v); };
        for (const Operation& op : graph_.operations(block)) {
          if (!IsWritten(op) || op.Is<PhiOp>() || op.Is<OsrValueOp>()) continue;
          ForEachInputVariable(op, read);
          const CallOp* call = op.TryCast<CallOp>();
          if (call && !IsPlainC(call->descriptor->descriptor)) {
            // The garbage collector may move what isn't reloaded.
            const std::vector<int>& reload = reloads_[call];
            for (int& v : state) {
              if (v >= 0 && IsTagged(v) &&
                  std::find(reload.begin(), reload.end(), v) == reload.end()) {
                v = -1;
              }
            }
          }
          ForEachOutputVariable(op, [&](int v) {
            if (!IsPure(op)) {
              ForEachInputVariable(
                  op, [&](int i) { CHECK_NE(local(i), local(v)); });
            }
            state[local(v)] = v;
          });
          ForEachOutputVariable(op, read);
        }
        for (const Block* s : SuccessorBlocks(block, graph_)) {
          State after = state;
          int predecessor = s->GetPredecessorIndex(&block);
          ForEachPhi(*s, [&](const PhiOp& phi, int v) {
            ForEachVariable(phi.input(predecessor), read);
            after[local(v)] = v;
          });
          ForEachPhi(
              *s, [&](const PhiOp&, int v) { CHECK_EQ(after[local(v)], v); });
          State& known = states[s->index().id()];
          if (known.empty()) {
            known = after;
            changed = true;
          }
          for (size_t i = 0; i < locals; ++i) {
            if (known[i] != after[i] && known[i] >= 0) {
              known[i] = -1;
              changed = true;
            }
          }
        }
      }
    }
  }

  // --- The frame -------------------------------------------------------------

  // From the entry stack pointer down: return address, fp (which v8_fp points
  // to), context, function, argument count, size of the raw part, raw part,
  // spilled tagged values and outgoing arguments. Addresses are relative to the
  // lowest one, since loads and stores can't have negative offsets.
  int FromFp(int offset) const {
    return frame_size_ - CommonFrameConstants::kFixedFrameSizeAboveFp + offset;
  }
  int RawSlot(int i) const {
    return FromFp(raw_base_) - stack_slot_bytes_ - 8 * (i + 1);
  }
  int SpillSlot(int i) const {
    return FromFp(raw_base_) - raw_size_ - 4 * (i + 1);
  }
  int TranslationSlot(int offset) const {
    return (frame_size_ - offset) / 4 - 1;
  }

  template <typename F>
  void ForEachStateValue(OpIndex state, F f) const {
    const FrameStateOp& op = graph_.Get(state).Cast<FrameStateOp>();
    if (op.inlined) ForEachStateValue(op.parent_frame_state(), f);
    for (OpIndex input : op.state_values()) {
      int v = VariableOf(input);
      if (v >= 0) f(v);
    }
  }
  // The variables to write to the raw part before deoptimizing.
  std::vector<int> RawValues(OpIndex state, bool eager) const {
    std::vector<int> result;
    ForEachStateValue(state, [&](int v) {
      if (!eager && IsTagged(v)) return;
      if (std::find(result.begin(), result.end(), v) == result.end()) {
        result.push_back(v);
      }
    });
    return result;
  }

  void LayOutFrame() {
    int raw_values = 0, outgoing = 0;
    for (const Block& block : graph_.blocks()) {
      for (const Operation& op : graph_.operations(block)) {
        if (op.Is<CheckExceptionOp>()) catches_ = true;
        if (const CallOp* call = op.TryCast<CallOp>()) {
          catches_ |=
              call->descriptor->lazy_deopt_on_throw == LazyDeoptOnThrow::kYes;
          if (!IsPlainC(call->descriptor->descriptor)) {
            outgoing = std::max<int>(outgoing, reloads_[&op].size() +
                                                   spill_only_[&op].size() +
                                                   StackArguments(*call));
          }
          if (call->HasFrameState()) {
            raw_values = std::max<int>(
                raw_values,
                RawValues(call->frame_state().value(), false).size());
          }
        } else if (const DeoptimizeIfOp* d = op.TryCast<DeoptimizeIfOp>()) {
          raw_values = std::max<int>(raw_values,
                                     RawValues(d->frame_state(), true).size());
        } else if (const DeoptimizeOp* d = op.TryCast<DeoptimizeOp>()) {
          raw_values = std::max<int>(raw_values,
                                     RawValues(d->frame_state(), true).size());
        } else if (const StackSlotOp* s = op.TryCast<StackSlotOp>()) {
          // The garbage collector doesn't look there. WebAssembly has them only
          // to pass references to C functions that don't allocate.
          if (s->is_tagged && !shared_) return Fail("tagged stack slot");
          stack_slot_bytes_ = RoundUp(stack_slot_bytes_ + s->size, 8);
          stack_slots_[graph_.Index(op).id()] = stack_slot_bytes_;
        }
      }
    }
    if (stack_slot_bytes_) stack_slot_bytes_ += 8;
    // The engine's own stack can't be measured, so the frame that V8 measures
    // is at least as large as the one that the engine is likely to need.
    int engine = 128 + 8 * std::min<int>(variables_.size(), 64);
    raw_size_ = std::max(stack_slot_bytes_ + 8 * raw_values, engine);
    frame_size_ = CommonFrameConstants::kFixedFrameSizeAboveFp - raw_base_ +
                  raw_size_ + 4 * outgoing;
    function_->stack_slots = frame_size_ / 4;
    function_->parameters = static_cast<int>(descriptor_->ParameterSlotCount());
  }

  void EmitPrologue() {
    low_ = out_->AddLocal(kWasmI32);
    parent_fp_ = out_->AddLocal(kWasmI32);
    exception_ = out_->AddLocal(kWasmI32);
    if (catches_) {
      native_sp_ = out_->AddLocal(kWasmI32);
      CallSlot(FunctionSlot(v8_get_native_sp), Signature({kWasmI32}, {}));
      out_->EmitSetLocal(native_sp_);
    }
    if (info_->is_osr()) return EmitOsrPrologue();
    ThreadBase();
    Load32(SpAddress());
    out_->EmitI32Const(frame_size_);
    out_->Emit(kExprI32Sub);
    out_->EmitSetLocal(low_);
    ThreadBase();
    Load32(FpAddress());
    out_->EmitSetLocal(parent_fp_);
    auto store = [&](int offset, uint32_t local) {
      out_->EmitGetLocal(low_);
      out_->EmitGetLocal(local);
      Store32(FromFp(offset));
    };
    store(CommonFrameConstants::kCallerFPOffset, parent_fp_);
    if (js_linkage_) {
      store(StandardFrameConstants::kContextOffset, 3);
      store(StandardFrameConstants::kFunctionOffset, 0);
      store(StandardFrameConstants::kArgCOffset, 2);
    } else {
      out_->EmitGetLocal(low_);
      out_->EmitI32Const(
          StackFrame::TypeToMarker(info_->GetOutputStackFrameType()));
      Store32(FromFp(CommonFrameConstants::kContextOrFrameTypeOffset));
      if (shared_) store(WasmFrameConstants::kWasmInstanceDataOffset, 1);
    }
    StoreRawSize(false);
    SetFp();
  }
  // On-stack replacement takes over the frame that the interpreter built. Its
  // registers are below the part that both kinds of frames have.
  void EmitOsrPrologue() {
    ThreadBase();
    Load32(FpAddress());
    out_->EmitI32Const(FromFp(0));
    out_->Emit(kExprI32Sub);
    out_->EmitSetLocal(low_);
    out_->EmitGetLocal(low_);
    Load32(FromFp(CommonFrameConstants::kCallerFPOffset));
    out_->EmitSetLocal(parent_fp_);
    int parameters = static_cast<int>(descriptor_->JSParameterCount());
    for (const Block& block : graph_.blocks()) {
      for (const Operation& op : graph_.operations(block)) {
        const OsrValueOp* value = op.TryCast<OsrValueOp>();
        if (!value || uses_[graph_.Index(op).id()] == 0) continue;
        out_->EmitGetLocal(low_);
        if (value->index == Linkage::kOsrContextSpillSlotIndex) {
          Load32(FromFp(StandardFrameConstants::kContextOffset));
        } else if (value->index < parameters) {
          Load32(frame_size_ + 4 * StackSlot(descriptor_, value->index + 1));
        } else {
          Load32(FromFp(8 - 4 * (value->index - parameters +
                                 StandardFrameConstants::kFixedSlotCount + 1)));
        }
        Set2(op);
      }
    }
    StoreRawSize(false);
  }
  void StoreRawSize(bool handler) {
    out_->EmitGetLocal(low_);
    out_->EmitI32Const(raw_size_ | (handler ? kCppFrameHasHandler : 0));
    Store32(FromFp(raw_base_));
  }
  void SetFp() {
    ThreadBase();
    out_->EmitGetLocal(low_);
    out_->EmitI32Const(FromFp(0));
    out_->Emit(kExprI32Add);
    Store32(FpAddress());
  }
  void Leave() {
    ThreadBase();
    out_->EmitGetLocal(low_);
    out_->EmitI32Const(frame_size_);
    out_->Emit(kExprI32Add);
    Store32(SpAddress());
    ThreadBase();
    out_->EmitGetLocal(parent_fp_);
    Store32(FpAddress());
  }

  // --- Control flow ----------------------------------------------------------

  struct Label {
    enum Kind { kOther, kBlock, kLoop } kind;
    uint32_t block;
  };
  void Open(WasmOpcode op, Label label = {Label::kOther, 0}) {
    out_->EmitWithU8(op, kVoidCode);
    labels_.push_back(label);
  }
  void Else() { out_->Emit(kExprElse); }
  void Close() {
    out_->Emit(kExprEnd);
    labels_.pop_back();
  }

  static bool IsBackedge(const Block& from, const Block& to) {
    return to.IsLoop() && to.index() <= from.index();
  }
  bool IsMerge(const Block& block) const {
    int forward = 0;
    for (const Block* p : block.PredecessorsIterable()) {
      if (!IsBackedge(*p, block)) ++forward;
    }
    return forward > 1;
  }

  void EmitTree(const Block& root) {
    if (++depth_ > 1500) return Fail("nesting");
    // The last merge comes after everything else, so it isn't nested. A long
    // function is a chain of those.
    for (const Block* block = &root; block && !failed_;) {
      if (block->IsLoop()) Open(kExprLoop, {Label::kLoop, block->index().id()});
      base::SmallVector<const Block*, 8> merges;
      for (const Block* child : block->Children()) {
        if (IsMerge(*child)) merges.push_back(child);
      }
      std::sort(merges.begin(), merges.end(),
                [](const Block* a, const Block* b) {
                  return a->index() > b->index();
                });
      for (const Block* m : merges) {
        Open(kExprBlock, {Label::kBlock, m->index().id()});
      }
      EmitBlock(*block);
      const Block* last = nullptr;
      for (size_t i = merges.size(); i-- > 0;) {
        Close();
        if (i == 0 && !block->IsLoop()) {
          last = merges[i];
        } else {
          EmitTree(*merges[i]);
        }
      }
      if (block->IsLoop()) Close();
      block = last;
    }
    --depth_;
  }

  void Branch(const Block& from, const Block& to) {
    int predecessor = to.GetPredecessorIndex(&from);
    base::SmallVector<uint32_t, 16> targets;
    for (const Operation& op : graph_.operations(to)) {
      const PhiOp* phi = op.TryCast<PhiOp>();
      if (!phi || IsUnused(op)) continue;
      int v = VariableOf(graph_.Index(op));
      int from = VariableOf(phi->input(predecessor));
      if (from >= 0 && variables_[from].local == variables_[v].local) continue;
      Push(phi->input(predecessor));
      targets.push_back(variables_[v].local);
    }
    for (size_t i = targets.size(); i-- > 0;) out_->EmitSetLocal(targets[i]);
    bool backedge = IsBackedge(from, to);
    if (!backedge && !IsMerge(to)) return EmitTree(to);
    Label::Kind kind = backedge ? Label::kLoop : Label::kBlock;
    for (size_t i = labels_.size(); i-- > 0;) {
      if (labels_[i].kind == kind && labels_[i].block == to.index().id()) {
        out_->EmitWithU32V(kExprBr,
                           static_cast<uint32_t>(labels_.size() - 1 - i));
        return;
      }
    }
    Fail("irreducible control flow");
  }

  void EmitBlock(const Block& block) {
    const Operation* previous = nullptr;
    for (const Operation& op : graph_.operations(block)) {
      if (previous && !failed_) EmitStatement(block, *previous, &op);
      previous = &op;
    }
    if (previous && !failed_) EmitStatement(block, *previous, nullptr);
  }

  // --- Constants -------------------------------------------------------------

  void PushObject(IndirectHandle<HeapObject> object) {
    if (HeapLayout::InReadOnlySpace(*object)) {
      return out_->EmitI32Const(static_cast<int32_t>((*object).ptr()));
    }
    std::vector<WasmFunction::Constant>& constants = function_->constants;
    size_t i = 0;
    while (i < constants.size() &&
           (constants[i].object.is_null() || *constants[i].object != *object)) {
      ++i;
    }
    if (i == constants.size()) constants.push_back({object, 0});
    LoadConstant(i);
  }
  void LoadConstant(size_t index) {
    PatchedConst(Patch::kConstant, static_cast<int>(index));
    Load32(0);
  }

  void PushConstant(const ConstantOp& op) {
    switch (op.kind) {
      case ConstantOp::Kind::kWord32:
        return out_->EmitI32Const(op.word32());
      case ConstantOp::Kind::kWord64:
        return out_->EmitI64Const(op.word64());
      case ConstantOp::Kind::kFloat32:
        return out_->EmitF32Const(
            base::bit_cast<float>(op.float32().get_bits()));
      case ConstantOp::Kind::kFloat64:
        return out_->EmitF64Const(
            base::bit_cast<double>(op.float64().get_bits()));
      case ConstantOp::Kind::kSmi:
        return out_->EmitI32Const(static_cast<int32_t>(op.smi().ptr()));
      case ConstantOp::Kind::kTaggedIndex:
        return out_->EmitI32Const(static_cast<int32_t>(
            TaggedIndex::FromIntptr(op.tagged_index()).ptr()));
      case ConstantOp::Kind::kExternal:
        if (IsRootRelative(op)) {
          PushRoot();
          out_->EmitI32Const(static_cast<int32_t>(
              op.external_reference().offset_from_root_register()));
          return out_->Emit(kExprI32Add);
        }
        return out_->EmitI32Const(
            static_cast<int32_t>(AddressOf(op.external_reference())));
      case ConstantOp::Kind::kNumber: {
        double value = op.number().get_scalar();
        int32_t smi;
        if (DoubleToSmiInteger(value, &smi)) {
          return out_->EmitI32Const(
              static_cast<int32_t>(Smi::FromInt(smi).ptr()));
        }
        function_->constants.push_back({{}, value});
        return LoadConstant(function_->constants.size() - 1);
      }
      case ConstantOp::Kind::kHeapObject:
      case ConstantOp::Kind::kTrustedHeapObject:
        if (shared_) return Fail("heap constant");
        return PushObject(op.handle());
      case ConstantOp::Kind::kRelocatableWasmIndirectCallTarget:
        return PatchedConst(Patch::kPointer, static_cast<int>(op.integral()));
      case ConstantOp::Kind::kRelocatableWasmCanonicalSignatureId:
        return out_->EmitI32Const(static_cast<int32_t>(op.integral()));
      default:
        return Fail("constant " + op.ToString());
    }
  }

  bool IsRootRelative(const ConstantOp& op) const {
    return shared_ && op.kind == ConstantOp::Kind::kExternal &&
           op.external_reference().IsIsolateFieldId();
  }
  uint32_t AddressOf(ExternalReference reference) {
    return static_cast<uint32_t>(reference.IsIsolateFieldId()
                                     ? isolate_->isolate_root() +
                                           reference.offset_from_root_register()
                                     : reference.address());
  }

  // --- Expressions -----------------------------------------------------------

  void Push(OpIndex input) {
    auto [index, output] = Resolve(input);
    const Operation& op = graph_.Get(index);
    if (const ConstantOp* constant = op.TryCast<ConstantOp>()) {
      return PushConstant(*constant);
    }
    if (op.Is<LoadRootRegisterOp>()) return PushRoot();
    if (folded_[index.id()]) return PushOperation(op);
    int v = first_variable_[index.id()];
    if (v < 0) return Fail("value of " + op.ToString());
    out_->EmitGetLocal(variables_[v + output].local);
  }

  // What to add to the operands of a load or store. Leaves the rest on the
  // stack.
  uint32_t PushAddress(OpIndex base, OptionalOpIndex index, int scale,
                       int offset, bool tagged_base) {
    if (tagged_base) offset -= kHeapObjectTag;
    const ConstantOp* constant = AsConstant(base);
    bool folded = constant && !index.valid() && !tagged_base &&
                  (constant->kind == ConstantOp::Kind::kExternal ||
                   constant->kind == ConstantOp::Kind::kWord32);
    if (folded && !IsRootRelative(*constant)) {
      out_->EmitI32Const(0);
      return offset + (constant->kind == ConstantOp::Kind::kExternal
                           ? AddressOf(constant->external_reference())
                           : constant->word32());
    }
    if (folded && IsRootRelative(*constant)) {
      PushRoot();
      return offset +
             static_cast<uint32_t>(
                 constant->external_reference().offset_from_root_register());
    }
    if (!shared_ && !index.valid() &&
        graph_.Get(base).Is<LoadRootRegisterOp>()) {
      out_->EmitI32Const(0);
      return static_cast<uint32_t>(isolate_->isolate_root()) + offset;
    }
    Push(base);
    if (index.valid()) {
      Push(index.value());
      if (scale) {
        out_->EmitI32Const(scale);
        out_->Emit(kExprI32Shl);
      }
      out_->Emit(kExprI32Add);
    }
    if (offset < 0) {
      out_->EmitI32Const(offset);
      out_->Emit(kExprI32Add);
      return 0;
    }
    return offset;
  }

  void EmitLoad(MemoryRepresentation rep, uint32_t offset) {
    switch (rep.value()) {
      case MemoryRepresentation::Enum::kInt8:
        return Memory(kExprI32LoadMem8S, 0, offset);
      case MemoryRepresentation::Enum::kUint8:
        return Memory(kExprI32LoadMem8U, 0, offset);
      case MemoryRepresentation::Enum::kInt16:
        return Memory(kExprI32LoadMem16S, 1, offset);
      case MemoryRepresentation::Enum::kUint16:
        return Memory(kExprI32LoadMem16U, 1, offset);
      case MemoryRepresentation::Enum::kInt64:
      case MemoryRepresentation::Enum::kUint64:
        return Memory(kExprI64LoadMem, 3, offset);
      case MemoryRepresentation::Enum::kFloat32:
        return Memory(kExprF32LoadMem, 2, offset);
      case MemoryRepresentation::Enum::kFloat64:
        return Memory(kExprF64LoadMem, 3, offset);
      case MemoryRepresentation::Enum::kSimd128:
        return Memory(kExprS128LoadMem, 4, offset);
      case MemoryRepresentation::Enum::kFloat16:
      case MemoryRepresentation::Enum::kSimd256:
        return Fail("load representation");
      default:
        return Load32(offset);
    }
  }
  void EmitStore(MemoryRepresentation rep, uint32_t offset) {
    switch (rep.value()) {
      case MemoryRepresentation::Enum::kInt8:
      case MemoryRepresentation::Enum::kUint8:
        return Memory(kExprI32StoreMem8, 0, offset);
      case MemoryRepresentation::Enum::kInt16:
      case MemoryRepresentation::Enum::kUint16:
        return Memory(kExprI32StoreMem16, 1, offset);
      case MemoryRepresentation::Enum::kInt64:
      case MemoryRepresentation::Enum::kUint64:
        return Memory(kExprI64StoreMem, 3, offset);
      case MemoryRepresentation::Enum::kFloat32:
        return Memory(kExprF32StoreMem, 2, offset);
      case MemoryRepresentation::Enum::kFloat64:
        return Memory(kExprF64StoreMem, 3, offset);
      case MemoryRepresentation::Enum::kSimd128:
        return Memory(kExprS128StoreMem, 4, offset);
      case MemoryRepresentation::Enum::kFloat16:
      case MemoryRepresentation::Enum::kSimd256:
        return Fail("store representation");
      default:
        return Store32(offset);
    }
  }

  // Pushes two operands and keeps them in temporaries as well.
  struct Operands {
    uint32_t a, b;
  };
  Operands PushBoth(const Operation& op, ValueType type) {
    Push(op.input(0));
    Operands t;
    t.a = AcquireTemp(type);
    out_->EmitSetLocal(t.a);
    Push(op.input(1));
    t.b = AcquireTemp(type);
    out_->EmitSetLocal(t.b);
    return t;
  }
  void Release(Operands t, ValueType type) {
    ReleaseTemp(type, t.a);
    ReleaseTemp(type, t.b);
  }

  void PushDivision(const WordBinopOp& b) {
    using K = WordBinopOp::Kind;
    bool is_signed = b.kind == K::kSignedDiv || b.kind == K::kSignedMod;
    bool mod = b.kind == K::kSignedMod || b.kind == K::kUnsignedMod;
    WasmOpcode op = b.kind == K::kSignedDiv     ? kExprI32DivS
                    : b.kind == K::kUnsignedDiv ? kExprI32DivU
                    : b.kind == K::kSignedMod   ? kExprI32RemS
                                                : kExprI32RemU;
    const ConstantOp* divisor = AsConstant(b.right());
    if (divisor && divisor->kind == ConstantOp::Kind::kWord32 &&
        divisor->word32() != 0 && divisor->word32() != 0xffffffffu) {
      Push(b.left());
      Push(b.right());
      return out_->Emit(op);
    }
    // As on ARM, dividing by zero gives zero and nothing traps.
    Operands t = PushBoth(b, kWasmI32);
    if (mod) {
      out_->EmitGetLocal(t.a);
    } else {
      out_->EmitI32Const(0);
    }
    if (is_signed && !mod) {
      out_->EmitI32Const(0);
      out_->EmitGetLocal(t.a);
      out_->Emit(kExprI32Sub);
      out_->EmitGetLocal(t.a);
      out_->EmitGetLocal(t.b);
      out_->EmitI32Const(1);
      out_->EmitGetLocal(t.b);
      out_->EmitI32Const(1);
      out_->Emit(kExprI32Add);
      out_->EmitI32Const(1);
      out_->Emit(kExprI32GtU);  // b is neither -1 nor 0
      out_->Emit(kExprSelect);
      out_->Emit(op);
      out_->EmitGetLocal(t.b);
      out_->EmitI32Const(-1);
      out_->Emit(kExprI32Eq);
      out_->Emit(kExprSelect);
    } else {
      out_->EmitGetLocal(t.a);
      out_->EmitGetLocal(t.b);
      out_->EmitI32Const(1);
      out_->EmitGetLocal(t.b);
      out_->Emit(kExprSelect);
      out_->Emit(op);
    }
    out_->EmitGetLocal(t.b);
    out_->Emit(kExprI32Eqz);
    out_->Emit(kExprSelect);
    Release(t, kWasmI32);
  }

  static uint32_t Slot(const void* function) {
    return static_cast<uint32_t>(reinterpret_cast<uintptr_t>(function));
  }
  template <typename F>
  static uint32_t FunctionSlot(F* function) {
    return static_cast<uint32_t>(reinterpret_cast<uintptr_t>(function));
  }

  void PushOperation(const Operation& op) {
    auto binary = [&](WasmOpcode code) {
      Push(op.input(0));
      Push(op.input(1));
      out_->Emit(code);
    };
    auto unary = [&](WasmOpcode code) {
      Push(op.input(0));
      out_->Emit(code);
    };
    switch (op.opcode) {
      case Opcode::kTaggedBitcast:
        return Push(op.input(0));
      case Opcode::kWordBinop: {
        const WordBinopOp& b = op.Cast<WordBinopOp>();
        bool wide = b.rep == WordRepresentation::Word64();
        using K = WordBinopOp::Kind;
        if (wide) {
          switch (b.kind) {
            case K::kAdd:
              return binary(kExprI64Add);
            case K::kSub:
              return binary(kExprI64Sub);
            case K::kMul:
              return binary(kExprI64Mul);
            case K::kBitwiseAnd:
              return binary(kExprI64And);
            case K::kBitwiseOr:
              return binary(kExprI64Ior);
            case K::kBitwiseXor:
              return binary(kExprI64Xor);
            case K::kSignedDiv:
              return binary(kExprI64DivS);
            case K::kUnsignedDiv:
              return binary(kExprI64DivU);
            case K::kSignedMod:
              return binary(kExprI64RemS);
            case K::kUnsignedMod:
              return binary(kExprI64RemU);
            default:
              return Fail(op.ToString());
          }
        }
        switch (b.kind) {
          case K::kAdd:
            return binary(kExprI32Add);
          case K::kSub:
            return binary(kExprI32Sub);
          case K::kMul:
            return binary(kExprI32Mul);
          case K::kBitwiseAnd:
            return binary(kExprI32And);
          case K::kBitwiseOr:
            return binary(kExprI32Ior);
          case K::kBitwiseXor:
            return binary(kExprI32Xor);
          case K::kSignedMulOverflownBits:
          case K::kUnsignedMulOverflownBits: {
            WasmOpcode extend = b.kind == K::kSignedMulOverflownBits
                                    ? kExprI64SConvertI32
                                    : kExprI64UConvertI32;
            Push(b.left());
            out_->Emit(extend);
            Push(b.right());
            out_->Emit(extend);
            out_->Emit(kExprI64Mul);
            out_->EmitI64Const(32);
            out_->Emit(kExprI64ShrU);
            return out_->Emit(kExprI32ConvertI64);
          }
          default:
            return PushDivision(b);
        }
      }
      case Opcode::kShift: {
        const ShiftOp& s = op.Cast<ShiftOp>();
        if (s.rep == WordRepresentation::Word64()) {
          Push(s.left());
          Push(s.right());
          out_->Emit(kExprI64UConvertI32);  // The amount is a Word32.
          switch (s.kind) {
            case ShiftOp::Kind::kShiftRightArithmeticShiftOutZeros:
            case ShiftOp::Kind::kShiftRightArithmetic:
              return out_->Emit(kExprI64ShrS);
            case ShiftOp::Kind::kShiftRightLogical:
              return out_->Emit(kExprI64ShrU);
            case ShiftOp::Kind::kShiftLeft:
              return out_->Emit(kExprI64Shl);
            case ShiftOp::Kind::kRotateRight:
              return out_->Emit(kExprI64Ror);
            case ShiftOp::Kind::kRotateLeft:
              return out_->Emit(kExprI64Rol);
          }
          UNREACHABLE();
        }
        switch (s.kind) {
          case ShiftOp::Kind::kShiftRightArithmeticShiftOutZeros:
          case ShiftOp::Kind::kShiftRightArithmetic:
            return binary(kExprI32ShrS);
          case ShiftOp::Kind::kShiftRightLogical:
            return binary(kExprI32ShrU);
          case ShiftOp::Kind::kShiftLeft:
            return binary(kExprI32Shl);
          case ShiftOp::Kind::kRotateRight:
            return binary(kExprI32Ror);
          case ShiftOp::Kind::kRotateLeft:
            return binary(kExprI32Rol);
        }
        UNREACHABLE();
      }
      case Opcode::kWordUnary: {
        const WordUnaryOp& u = op.Cast<WordUnaryOp>();
        if (u.rep == WordRepresentation::Word64()) {
          switch (u.kind) {
            case WordUnaryOp::Kind::kReverseBytes: {
              // Of a vector with the word in each half.
              Push(op.input(0));
              out_->EmitWithPrefix(kExprI64x2Splat);
              out_->EmitWithPrefix(kExprS128Const);
              for (int i = 16; i-- > 0;) out_->EmitByte(i % 8);
              out_->EmitWithPrefix(kExprI8x16Swizzle);
              out_->EmitWithPrefix(kExprI64x2ExtractLane);
              return out_->EmitByte(0);
            }
            case WordUnaryOp::Kind::kCountLeadingZeros:
              return unary(kExprI64Clz);
            case WordUnaryOp::Kind::kCountTrailingZeros:
              return unary(kExprI64Ctz);
            case WordUnaryOp::Kind::kPopCount:
              return unary(kExprI64Popcnt);
            case WordUnaryOp::Kind::kSignExtend8:
              return unary(kExprI64SExtendI8);
            case WordUnaryOp::Kind::kSignExtend16:
              return unary(kExprI64SExtendI16);
          }
          UNREACHABLE();
        }
        switch (u.kind) {
          case WordUnaryOp::Kind::kReverseBytes: {
            // (rotl(x, 8) & 0x00ff00ff) | (rotr(x, 8) & 0xff00ff00)
            Push(op.input(0));
            uint32_t t = AcquireTemp(kWasmI32);
            out_->EmitTeeLocal(t);
            out_->EmitI32Const(8);
            out_->Emit(kExprI32Rol);
            out_->EmitI32Const(0x00ff00ff);
            out_->Emit(kExprI32And);
            out_->EmitGetLocal(t);
            out_->EmitI32Const(8);
            out_->Emit(kExprI32Ror);
            out_->EmitI32Const(0xff00ff00);
            out_->Emit(kExprI32And);
            ReleaseTemp(kWasmI32, t);
            return out_->Emit(kExprI32Ior);
          }
          case WordUnaryOp::Kind::kCountLeadingZeros:
            return unary(kExprI32Clz);
          case WordUnaryOp::Kind::kCountTrailingZeros:
            return unary(kExprI32Ctz);
          case WordUnaryOp::Kind::kPopCount:
            return unary(kExprI32Popcnt);
          case WordUnaryOp::Kind::kSignExtend8:
            return unary(kExprI32SExtendI8);
          case WordUnaryOp::Kind::kSignExtend16:
            return unary(kExprI32SExtendI16);
        }
        UNREACHABLE();
      }
      case Opcode::kComparison: {
        const ComparisonOp& c = op.Cast<ComparisonOp>();
        // In the order of the kinds: ==, <, <=, u<, u<=.
        int row = c.rep == RegisterRepresentation::Float64()   ? 0
                  : c.rep == RegisterRepresentation::Float32() ? 1
                  : c.rep == RegisterRepresentation::Word64()  ? 2
                                                               : 3;
        static constexpr WasmOpcode kCodes[4][5] = {
            {kExprF64Eq, kExprF64Lt, kExprF64Le},
            {kExprF32Eq, kExprF32Lt, kExprF32Le},
            {kExprI64Eq, kExprI64LtS, kExprI64LeS, kExprI64LtU, kExprI64LeU},
            {kExprI32Eq, kExprI32LtS, kExprI32LeS, kExprI32LtU, kExprI32LeU}};
        const ConstantOp* right = AsConstant(c.right());
        if (row == 3 && c.kind == ComparisonOp::Kind::kEqual && right &&
            right->kind == ConstantOp::Kind::kWord32 && right->word32() == 0) {
          return unary(kExprI32Eqz);
        }
        switch (c.kind) {
          case ComparisonOp::Kind::kEqual:
            return binary(kCodes[row][0]);
          case ComparisonOp::Kind::kSignedLessThan:
            return binary(kCodes[row][1]);
          case ComparisonOp::Kind::kSignedLessThanOrEqual:
            return binary(kCodes[row][2]);
          case ComparisonOp::Kind::kUnsignedLessThan:
            return binary(kCodes[row][3]);
          case ComparisonOp::Kind::kUnsignedLessThanOrEqual:
            return binary(kCodes[row][4]);
        }
        UNREACHABLE();
      }
      case Opcode::kFloatBinop: {
        const FloatBinopOp& b = op.Cast<FloatBinopOp>();
        using K = FloatBinopOp::Kind;
        bool narrow = b.rep == FloatRepresentation::Float32();
        switch (b.kind) {
          case K::kAdd:
            return binary(narrow ? kExprF32Add : kExprF64Add);
          case K::kSub:
            return binary(narrow ? kExprF32Sub : kExprF64Sub);
          case K::kMul:
            return binary(narrow ? kExprF32Mul : kExprF64Mul);
          case K::kDiv:
            return binary(narrow ? kExprF32Div : kExprF64Div);
          case K::kMin:
            return binary(narrow ? kExprF32Min : kExprF64Min);
          case K::kMax:
            return binary(narrow ? kExprF32Max : kExprF64Max);
          default:
            break;
        }
        if (narrow) return Fail(op.ToString());
        Push(b.left());
        Push(b.right());
        return CallSlot(FunctionSlot(b.kind == K::kMod     ? v8_f64_mod
                                     : b.kind == K::kPower ? v8_f64_pow
                                                           : v8_f64_atan2),
                        Signature({kWasmF64}, {kWasmF64, kWasmF64}));
      }
      case Opcode::kFloatUnary: {
        const FloatUnaryOp& u = op.Cast<FloatUnaryOp>();
        using K = FloatUnaryOp::Kind;
        bool narrow = u.rep == FloatRepresentation::Float32();
        switch (u.kind) {
          case K::kAbs:
            return unary(narrow ? kExprF32Abs : kExprF64Abs);
          case K::kNegate:
            return unary(narrow ? kExprF32Neg : kExprF64Neg);
          case K::kRoundUp:
            return unary(narrow ? kExprF32Ceil : kExprF64Ceil);
          case K::kRoundDown:
            return unary(narrow ? kExprF32Floor : kExprF64Floor);
          case K::kRoundToZero:
            return unary(narrow ? kExprF32Trunc : kExprF64Trunc);
          case K::kRoundTiesEven:
            return unary(narrow ? kExprF32NearestInt : kExprF64NearestInt);
          case K::kSqrt:
            return unary(narrow ? kExprF32Sqrt : kExprF64Sqrt);
          case K::kSilenceNaN: {
            ValueType type = narrow ? kWasmF32 : kWasmF64;
            Push(op.input(0));
            uint32_t t = AcquireTemp(type);
            out_->EmitTeeLocal(t);
            if (narrow) {
              out_->EmitF32Const(std::numeric_limits<float>::quiet_NaN());
            } else {
              out_->EmitF64Const(std::numeric_limits<double>::quiet_NaN());
            }
            out_->EmitGetLocal(t);
            out_->EmitGetLocal(t);
            out_->Emit(narrow ? kExprF32Eq : kExprF64Eq);
            ReleaseTemp(type, t);
            return out_->Emit(kExprSelect);
          }
          default:
            break;
        }
        if (narrow) return Fail(op.ToString());
        Push(op.input(0));
        uint32_t slot = 0;
        switch (u.kind) {
#define V(name)                         \
  case K::k##name:                      \
    slot = FunctionSlot(v8_f64_##name); \
    break;
          FOR_EACH_LIBM(V)
#undef V
          default:
            return Fail(op.ToString());
        }
        return CallSlot(slot, Signature({kWasmF64}, {kWasmF64}));
      }
      case Opcode::kChange:
        return PushChange(op.Cast<ChangeOp>());
      case Opcode::kBitcastWord32PairToFloat64:
        PushPair(op.input(1), op.input(0));
        return out_->Emit(kExprF64ReinterpretI64);
      case Opcode::kSelect: {
        Push(op.input(1));
        Push(op.input(2));
        Push(op.input(0));
        return out_->Emit(kExprSelect);
      }
      case Opcode::kLoad: {
        const LoadOp& l = op.Cast<LoadOp>();
        return EmitLoad(l.loaded_rep,
                        PushAddress(l.base(), l.index(), l.element_size_log2,
                                    l.offset, l.kind.tagged_base));
      }
      default:
        return PushSimd(op);
    }
  }

  // The operations have the names of the instructions they come from.
  static wasm::WasmOpcode SimdOpcode(const Operation& op) {
#define SAME(name)    \
  case Kind::k##name: \
    return wasm::kExpr##name;
#define SPLAT(name)   \
  case Kind::k##name: \
    return wasm::kExpr##name##Splat;
    switch (op.opcode) {
      case Opcode::kSimd128Binop: {
        using Kind = Simd128BinopOp::Kind;
        switch (op.Cast<Simd128BinopOp>().kind) {
          FOREACH_SIMD_128_BINARY_MANDATORY_OPCODE(SAME)
          default:
            return wasm::kExprUnreachable;
        }
      }
      case Opcode::kSimd128Unary: {
        using Kind = Simd128UnaryOp::Kind;
        switch (op.Cast<Simd128UnaryOp>().kind) {
          FOREACH_SIMD_128_UNARY_NON_OPTIONAL_OPCODE(SAME)
          SAME(F32x4Ceil)
          SAME(F32x4Floor)
          SAME(F32x4Trunc)
          SAME(F32x4NearestInt)
          SAME(F64x2Ceil)
          SAME(F64x2Floor)
          SAME(F64x2Trunc)
          SAME(F64x2NearestInt)
          default:
            return wasm::kExprUnreachable;
        }
      }
      case Opcode::kSimd128Shift: {
        using Kind = Simd128ShiftOp::Kind;
        switch (op.Cast<Simd128ShiftOp>().kind) {
          FOREACH_SIMD_128_SHIFT_OPCODE(SAME)
        }
      }
      case Opcode::kSimd128Test: {
        using Kind = Simd128TestOp::Kind;
        switch (op.Cast<Simd128TestOp>().kind) {
          FOREACH_SIMD_128_TEST_OPCODE(SAME)
        }
      }
      case Opcode::kSimd128Splat: {
        using Kind = Simd128SplatOp::Kind;
        switch (op.Cast<Simd128SplatOp>().kind) {
          FOREACH_SIMD_128_SPLAT_MANDATORY_OPCODE(SPLAT)
          default:
            return wasm::kExprUnreachable;
        }
      }
      case Opcode::kSimd128Ternary: {
        using Kind = Simd128TernaryOp::Kind;
        switch (op.Cast<Simd128TernaryOp>().kind) {
          FOREACH_SIMD_128_TERNARY_MASK_OPCODE(SAME)
          FOREACH_SIMD_128_TERNARY_OTHER_OPCODE(SAME)
          default:
            return wasm::kExprUnreachable;
        }
      }
      case Opcode::kSimd128ExtractLane:
        switch (op.Cast<Simd128ExtractLaneOp>().kind) {
          case Simd128ExtractLaneOp::Kind::kI8x16S:
            return wasm::kExprI8x16ExtractLaneS;
          case Simd128ExtractLaneOp::Kind::kI8x16U:
            return wasm::kExprI8x16ExtractLaneU;
          case Simd128ExtractLaneOp::Kind::kI16x8S:
            return wasm::kExprI16x8ExtractLaneS;
          case Simd128ExtractLaneOp::Kind::kI16x8U:
            return wasm::kExprI16x8ExtractLaneU;
          case Simd128ExtractLaneOp::Kind::kI32x4:
            return wasm::kExprI32x4ExtractLane;
          case Simd128ExtractLaneOp::Kind::kI64x2:
            return wasm::kExprI64x2ExtractLane;
          case Simd128ExtractLaneOp::Kind::kF32x4:
            return wasm::kExprF32x4ExtractLane;
          case Simd128ExtractLaneOp::Kind::kF64x2:
            return wasm::kExprF64x2ExtractLane;
          case Simd128ExtractLaneOp::Kind::kF16x8:
            return wasm::kExprUnreachable;
        }
      case Opcode::kSimd128ReplaceLane:
        switch (op.Cast<Simd128ReplaceLaneOp>().kind) {
          case Simd128ReplaceLaneOp::Kind::kI8x16:
            return wasm::kExprI8x16ReplaceLane;
          case Simd128ReplaceLaneOp::Kind::kI16x8:
            return wasm::kExprI16x8ReplaceLane;
          case Simd128ReplaceLaneOp::Kind::kI32x4:
            return wasm::kExprI32x4ReplaceLane;
          case Simd128ReplaceLaneOp::Kind::kI64x2:
            return wasm::kExprI64x2ReplaceLane;
          case Simd128ReplaceLaneOp::Kind::kF32x4:
            return wasm::kExprF32x4ReplaceLane;
          case Simd128ReplaceLaneOp::Kind::kF64x2:
            return wasm::kExprF64x2ReplaceLane;
          case Simd128ReplaceLaneOp::Kind::kF16x8:
            return wasm::kExprUnreachable;
        }
      case Opcode::kSimd128Constant:
        return wasm::kExprS128Const;
      case Opcode::kSimd128Shuffle:
        return wasm::kExprI8x16Shuffle;
      default:
        return wasm::kExprUnreachable;
    }
#undef SAME
#undef SPLAT
  }

  static bool IsSelect(Simd128TernaryOp::Kind kind) {
    switch (kind) {
#define SELECT(name) case Simd128TernaryOp::Kind::k##name:
      FOREACH_SIMD_128_TERNARY_MASK_OPCODE(SELECT)
#undef SELECT
      return true;
      default:
        return false;
    }
  }

  void PushSimd(const Operation& op) {
    WasmOpcode opcode = SimdOpcode(op);
    if (opcode == wasm::kExprUnreachable) return Fail(op.ToString());
    const auto* ternary = op.TryCast<Simd128TernaryOp>();
    if (ternary && IsSelect(ternary->kind)) {
      // V8 has the mask first, and WebAssembly last.
      Push(ternary->second());
      Push(ternary->third());
      Push(ternary->first());
    } else {
      for (OpIndex input : op.inputs()) Push(input);
    }
    out_->EmitWithPrefix(opcode);
    if (const auto* constant = op.TryCast<Simd128ConstantOp>()) {
      out_->EmitCode(constant->value, kSimd128Size);
    } else if (const auto* shuffle = op.TryCast<Simd128ShuffleOp>()) {
      // Of the ones that set fewer lanes, nobody reads the others.
      out_->EmitCode(shuffle->shuffle, kSimd128Size);
    } else if (const auto* extract = op.TryCast<Simd128ExtractLaneOp>()) {
      out_->EmitByte(extract->lane);
    } else if (const auto* replace = op.TryCast<Simd128ReplaceLaneOp>()) {
      out_->EmitByte(replace->lane);
    }
  }

  void PushPair(OpIndex low, OpIndex high) {
    Push(low);
    out_->Emit(kExprI64UConvertI32);
    Push(high);
    out_->Emit(kExprI64UConvertI32);
    out_->EmitI64Const(32);
    out_->Emit(kExprI64Shl);
    out_->Emit(kExprI64Ior);
  }

  void Saturate(bool from_f64, bool is_signed, bool wide) {
    out_->EmitWithPrefix(wide ? from_f64    ? is_signed ? kExprI64SConvertSatF64
                                                        : kExprI64UConvertSatF64
                                : is_signed ? kExprI64SConvertSatF32
                                            : kExprI64UConvertSatF32
                         : from_f64  ? is_signed ? kExprI32SConvertSatF64
                                                 : kExprI32UConvertSatF64
                         : is_signed ? kExprI32SConvertSatF32
                                     : kExprI32UConvertSatF32);
  }

  // Like Saturate(), but a number above the range gives the smallest integer.
  // Callers find out about overflow by converting back, and the largest integer
  // would round up to the first number above the range.
  void TruncateOverflowToMin(bool from_f64, bool is_signed, bool wide) {
    ValueType from = from_f64 ? kWasmF64 : kWasmF32;
    double limit = std::ldexp(1.0, (wide ? 64 : 32) - is_signed);
    uint32_t x = AcquireTemp(from);
    out_->EmitTeeLocal(x);
    Saturate(from_f64, is_signed, wide);
    out_->EmitGetLocal(x);
    if (from_f64) {
      out_->EmitF64Const(limit);
      out_->Emit(kExprF64Ge);
    } else {
      out_->EmitF32Const(static_cast<float>(limit));
      out_->Emit(kExprF32Ge);
    }
    if (wide) out_->Emit(kExprI64UConvertI32);
    out_->Emit(wide ? kExprI64Add : kExprI32Add);
    ReleaseTemp(from, x);
  }

  void PushChange(const ChangeOp& c) {
    using K = ChangeOp::Kind;
    using R = RegisterRepresentation;
    bool from64 = c.from == R::Float64(), to64 = c.to == R::Float64();
    Push(c.input());
    switch (c.kind) {
      case K::kFloatConversion:
        if (c.from == c.to) return;
        return out_->Emit(from64 ? kExprF32ConvertF64 : kExprF64ConvertF32);
      case K::kSignedToFloat:
        if (c.from == R::Word64())
          return out_->Emit(to64 ? kExprF64SConvertI64 : kExprF32SConvertI64);
        return out_->Emit(to64 ? kExprF64SConvertI32 : kExprF32SConvertI32);
      case K::kUnsignedToFloat:
        if (c.from == R::Word64())
          return out_->Emit(to64 ? kExprF64UConvertI64 : kExprF32UConvertI64);
        return out_->Emit(to64 ? kExprF64UConvertI32 : kExprF32UConvertI32);
      case K::kZeroExtend:
        return out_->Emit(kExprI64UConvertI32);
      case K::kSignExtend:
        return out_->Emit(kExprI64SConvertI32);
      case K::kTruncate:
        return out_->Emit(kExprI32ConvertI64);
      case K::kExtractLowHalf:
        out_->Emit(kExprI64ReinterpretF64);
        return out_->Emit(kExprI32ConvertI64);
      case K::kExtractHighHalf:
        out_->Emit(kExprI64ReinterpretF64);
        out_->EmitI64Const(32);
        out_->Emit(kExprI64ShrU);
        return out_->Emit(kExprI32ConvertI64);
      case K::kSignedFloatTruncateOverflowToMin:
      case K::kUnsignedFloatTruncateOverflowToMin: {
        bool is_signed = c.kind == K::kSignedFloatTruncateOverflowToMin;
        bool wide = c.to == R::Word64();
        // The other assumptions rule out an overflow.
        if (c.assumption != ChangeOp::Assumption::kNoAssumption) {
          return Saturate(from64, is_signed, wide);
        }
        return TruncateOverflowToMin(from64, is_signed, wide);
      }
      case K::kJSFloatTruncate: {
        // The low half of a wider conversion, unless even that is too narrow.
        uint32_t x = AcquireTemp(kWasmF64), t = AcquireTemp(kWasmI64);
        out_->EmitTeeLocal(x);
        Saturate(true, true, true);
        out_->EmitTeeLocal(t);
        out_->EmitI64Const(std::numeric_limits<int64_t>::max());
        out_->Emit(kExprI64Sub);
        out_->EmitI64Const(2);
        out_->Emit(kExprI64LtU);
        out_->EmitWithU8(kExprIf, kI32Code);
        out_->EmitGetLocal(x);
        CallSlot(FunctionSlot(v8_js_truncate_slow),
                 Signature({kWasmI32}, {kWasmF64}));
        Else();
        out_->EmitGetLocal(t);
        out_->Emit(kExprI32ConvertI64);
        out_->Emit(kExprEnd);
        ReleaseTemp(kWasmF64, x);
        ReleaseTemp(kWasmI64, t);
        return;
      }
      case K::kBitcast:
        if (c.from == R::Float32()) return out_->Emit(kExprI32ReinterpretF32);
        if (c.to == R::Float32()) return out_->Emit(kExprF32ReinterpretI32);
        if (from64) return out_->Emit(kExprI64ReinterpretF64);
        if (to64) return out_->Emit(kExprF64ReinterpretI64);
        return;
      default:
        break;
    }
    Fail(c.ToString());
  }

  // --- Statements ------------------------------------------------------------

  void Set2(const Operation& op, int output = 0) {
    out_->EmitSetLocal(
        variables_[first_variable_[graph_.Index(op).id()] + output].local);
  }
  uint32_t LocalOf(const Operation& op, int output) {
    return variables_[first_variable_[graph_.Index(op).id()] + output].local;
  }

  void EmitStatement(const Block& block, const Operation& op,
                     const Operation* next) {
    if (folded_[graph_.Index(op).id()] || IsAlias(op) || IsUnused(op)) return;
    if (IsPure(op)) {
      PushOperation(op);
      return Set2(op);
    }
    switch (op.opcode) {
      case Opcode::kPhi:
      case Opcode::kFrameState:
      case Opcode::kRetain:
      case Opcode::kComment:
      case Opcode::kStaticAssert:
      case Opcode::kAssumeMap:
      case Opcode::kDead:
      case Opcode::kPause:
      case Opcode::kConstant:
      case Opcode::kLoadRootRegister:
      case Opcode::kOsrValue:
        return;
      case Opcode::kParameter: {
        const ParameterOp& p = op.Cast<ParameterOp>();
        size_t input = p.parameter_index + 1;
        if (shared_) {
          out_->EmitGetLocal(static_cast<uint32_t>(input));
        } else if (IsStackInput(descriptor_, input)) {
          out_->EmitGetLocal(low_);
          Load32(frame_size_ + 4 * StackSlot(descriptor_, input));
        } else {
          int parameter = 0;
          for (size_t i = 0; i < input; ++i) {
            if (!IsStackInput(descriptor_, i)) ++parameter;
          }
          out_->EmitGetLocal(parameter);
        }
        return Set2(op);
      }
      case Opcode::kFrameConstant:
        switch (op.Cast<FrameConstantOp>().kind) {
          case FrameConstantOp::Kind::kStackCheckOffset:
            out_->EmitI32Const(0);
            break;
          case FrameConstantOp::Kind::kFramePointer:
            out_->EmitGetLocal(low_);
            out_->EmitI32Const(FromFp(0));
            out_->Emit(kExprI32Add);
            break;
          case FrameConstantOp::Kind::kParentFramePointer:
            out_->EmitGetLocal(parent_fp_);
            break;
        }
        return Set2(op);
      case Opcode::kStackSlot:
        out_->EmitGetLocal(low_);
        out_->EmitI32Const(FromFp(raw_base_) -
                           stack_slots_[graph_.Index(op).id()]);
        out_->Emit(kExprI32Add);
        out_->EmitI32Const(~7);
        out_->Emit(kExprI32And);
        return Set2(op);
      case Opcode::kStackPointerGreaterThan:
        out_->EmitGetLocal(low_);
        Push(op.input(0));
        out_->Emit(kExprI32GtU);
        return Set2(op);
      case Opcode::kOverflowCheckedBinop: {
        const OverflowCheckedBinopOp& b = op.Cast<OverflowCheckedBinopOp>();
        using K = OverflowCheckedBinopOp::Kind;
        if (b.rep != WordRepresentation::Word32()) return Fail(op.ToString());
        if (b.kind == K::kSignedMul) {
          uint32_t t = AcquireTemp(kWasmI64);
          Push(b.left());
          out_->Emit(kExprI64SConvertI32);
          Push(b.right());
          out_->Emit(kExprI64SConvertI32);
          out_->Emit(kExprI64Mul);
          out_->EmitTeeLocal(t);
          out_->Emit(kExprI32ConvertI64);
          out_->EmitTeeLocal(LocalOf(op, 0));
          out_->Emit(kExprI64SConvertI32);
          out_->EmitGetLocal(t);
          out_->Emit(kExprI64Ne);
          ReleaseTemp(kWasmI64, t);
          return Set2(op, 1);
        }
        bool sub = b.kind == K::kSignedSub;
        Operands t = PushBoth(op, kWasmI32);
        uint32_t r = LocalOf(op, 0);
        out_->EmitGetLocal(t.a);
        out_->EmitGetLocal(t.b);
        out_->Emit(sub ? kExprI32Sub : kExprI32Add);
        out_->EmitSetLocal(r);
        // Overflow: the sign of the result is wrong.
        out_->EmitGetLocal(t.a);
        out_->EmitGetLocal(r);
        out_->Emit(kExprI32Xor);
        out_->EmitGetLocal(sub ? t.a : t.b);
        out_->EmitGetLocal(sub ? t.b : r);
        out_->Emit(kExprI32Xor);
        out_->Emit(kExprI32And);
        out_->EmitI32Const(0);
        out_->Emit(kExprI32LtS);
        Release(t, kWasmI32);
        return Set2(op, 1);
      }
      case Opcode::kOverflowCheckedUnary: {
        // The absolute value.
        Push(op.input(0));
        uint32_t t = AcquireTemp(kWasmI32), r = LocalOf(op, 0);
        out_->EmitSetLocal(t);
        out_->EmitI32Const(0);
        out_->EmitGetLocal(t);
        out_->Emit(kExprI32Sub);
        out_->EmitGetLocal(t);
        out_->EmitGetLocal(t);
        out_->EmitI32Const(0);
        out_->Emit(kExprI32LtS);
        out_->Emit(kExprSelect);
        out_->EmitTeeLocal(r);
        out_->EmitI32Const(0);
        out_->Emit(kExprI32LtS);
        ReleaseTemp(kWasmI32, t);
        return Set2(op, 1);
      }
      case Opcode::kWord32PairBinop: {
        const Word32PairBinopOp& b = op.Cast<Word32PairBinopOp>();
        using K = Word32PairBinopOp::Kind;
        PushPair(op.input(0), op.input(1));
        if (b.kind == K::kAdd || b.kind == K::kSub || b.kind == K::kMul) {
          PushPair(op.input(2), op.input(3));
          out_->Emit(b.kind == K::kAdd   ? kExprI64Add
                     : b.kind == K::kSub ? kExprI64Sub
                                         : kExprI64Mul);
        } else {
          Push(op.input(2));
          out_->Emit(kExprI64UConvertI32);
          out_->Emit(b.kind == K::kShiftLeft              ? kExprI64Shl
                     : b.kind == K::kShiftRightArithmetic ? kExprI64ShrS
                                                          : kExprI64ShrU);
        }
        return SetPair(LocalOf(op, 0), LocalOf(op, 1));
      }
      case Opcode::kTryChange: {
        const TryChangeOp& c = op.Cast<TryChangeOp>();
        if (c.to != WordRepresentation::Word32() ||
            c.from != FloatRepresentation::Float64()) {
          return Fail(op.ToString());
        }
        bool is_signed =
            c.kind == TryChangeOp::Kind::kSignedFloatTruncateOverflowUndefined;
        Push(op.input(0));
        uint32_t x = AcquireTemp(kWasmF64);
        out_->EmitTeeLocal(x);
        out_->EmitF64Const(is_signed ? -2147483649.0 : -1.0);
        out_->Emit(kExprF64Gt);
        out_->EmitGetLocal(x);
        out_->EmitF64Const(is_signed ? 2147483648.0 : 4294967296.0);
        out_->Emit(kExprF64Lt);
        out_->Emit(kExprI32And);
        Set2(op, 1);
        out_->EmitGetLocal(x);
        Saturate(true, is_signed, false);
        ReleaseTemp(kWasmF64, x);
        return Set2(op, 0);
      }
      case Opcode::kLoad: {  // Atomic ones.
        const LoadOp& l = op.Cast<LoadOp>();
        uint32_t offset = PushAddress(l.base(), l.index(), l.element_size_log2,
                                      l.offset, l.kind.tagged_base);
        Atomic(kExprI32AtomicLoad, l.loaded_rep, l.result_rep, offset);
        return Set2(op);
      }
      case Opcode::kAtomicRMW:
        EmitAtomicRMW(op.Cast<AtomicRMWOp>());
        return Set2(op);
      case Opcode::kStore:
        return EmitStoreOperation(op.Cast<StoreOp>());
      case Opcode::kSimd128LoadTransform: {
        // The kinds are in the order of the instructions.
        using K = Simd128LoadTransformOp::TransformKind;
        const auto& l = op.Cast<Simd128LoadTransformOp>();
        static_assert(static_cast<int>(K::k64Splat) ==
                      kExprS128Load64Splat - kExprS128Load8x8S);
        int kind = static_cast<int>(l.transform_kind);
        uint32_t offset = PushAddress(l.base(), l.index(), 0, l.offset, false);
        Memory(l.transform_kind == K::k32Zero   ? kExprS128Load32Zero
               : l.transform_kind == K::k64Zero ? kExprS128Load64Zero
                                                : Plus(kExprS128Load8x8S, kind),
               0, offset);
        return Set2(op);
      }
      case Opcode::kSimd128LaneMemory: {
        const auto& l = op.Cast<Simd128LaneMemoryOp>();
        bool load = l.mode == Simd128LaneMemoryOp::Mode::kLoad;
        uint32_t offset = PushAddress(l.base(), l.index(), 0, l.offset, false);
        Push(l.value());
        Memory(Plus(load ? kExprS128Load8Lane : kExprS128Store8Lane,
                    static_cast<int>(l.lane_kind)),
               0, offset);
        out_->EmitByte(l.lane);
        return load ? Set2(op) : void();
      }
      case Opcode::kMemoryBarrier:
        out_->EmitWithPrefix(kExprAtomicFence);
        return out_->EmitByte(0);
      case Opcode::kCall:
        return EmitCall(block, op.Cast<CallOp>(), next);
      case Opcode::kCatchBlockBegin:
        out_->EmitGetLocal(exception_);
        return Set2(op);
      case Opcode::kDeoptimizeIf: {
        const DeoptimizeIfOp& d = op.Cast<DeoptimizeIfOp>();
        Push(d.condition());
        if (d.negated) out_->Emit(kExprI32Eqz);
        Open(kExprIf);
        EmitEagerDeopt(d.frame_state(), d.parameters);
        return Close();
      }
      case Opcode::kDeoptimize:
        return EmitEagerDeopt(op.Cast<DeoptimizeOp>().frame_state(),
                              op.Cast<DeoptimizeOp>().parameters);
      case Opcode::kCheckException:
        return Branch(block, *op.Cast<CheckExceptionOp>().didnt_throw_block);
      case Opcode::kGoto:
        return Branch(block, *op.Cast<GotoOp>().destination);
      case Opcode::kBranch: {
        const BranchOp& b = op.Cast<BranchOp>();
        Push(b.condition());
        Open(kExprIf);
        Branch(block, *b.if_true);
        Else();
        Branch(block, *b.if_false);
        return Close();
      }
      case Opcode::kSwitch:
        return EmitSwitch(block, op.Cast<SwitchOp>());
      case Opcode::kReturn: {
        const ReturnOp& r = op.Cast<ReturnOp>();
        // A function without results still has a value here.
        size_t count = shared_ ? descriptor_->ReturnCount() : 1;
        if (r.return_values().size() < count) return Fail("return");
        for (size_t i = 0; i < count; ++i) Push(r.return_values()[i]);
        Leave();
        return out_->Emit(kExprReturn);
      }
      case Opcode::kTrapIf:
        return EmitTrapIf(op.Cast<TrapIfOp>());
      case Opcode::kTailCall:
        return EmitTailCall(op.Cast<TailCallOp>());
      case Opcode::kUnreachable:
      case Opcode::kDebugBreak:
        return out_->Emit(kExprUnreachable);
      default:
        return Fail(op.ToString());
    }
  }

  void SetPair(uint32_t low, uint32_t high) {
    uint32_t t = AcquireTemp(kWasmI64);
    out_->EmitTeeLocal(t);
    out_->Emit(kExprI32ConvertI64);
    out_->EmitSetLocal(low);
    out_->EmitGetLocal(t);
    out_->EmitI64Const(32);
    out_->Emit(kExprI64ShrU);
    out_->Emit(kExprI32ConvertI64);
    out_->EmitSetLocal(high);
    ReleaseTemp(kWasmI64, t);
  }

  void EmitSwitch(const Block& block, const SwitchOp& s) {
    int32_t low = std::numeric_limits<int32_t>::max();
    int32_t high = std::numeric_limits<int32_t>::min();
    for (const SwitchOp::Case& c : s.cases) {
      low = std::min(low, c.value);
      high = std::max(high, c.value);
    }
    int64_t range = static_cast<int64_t>(high) - low + 1;
    if (s.cases.size() > 3 &&
        range < 4 * static_cast<int64_t>(s.cases.size()) + 16) {
      // One label for each case, and the default outside of them.
      uint32_t n = static_cast<uint32_t>(s.cases.size());
      for (uint32_t i = 0; i <= n; ++i) Open(kExprBlock);
      Push(s.input());
      out_->EmitI32Const(low);
      out_->Emit(kExprI32Sub);
      out_->EmitWithU32V(kExprBrTable, static_cast<uint32_t>(range));
      std::vector<uint32_t> table(range, n);
      for (uint32_t i = 0; i < n; ++i) table[s.cases[i].value - low] = i;
      for (uint32_t t : table) out_->EmitU32V(t);
      out_->EmitU32V(n);
      for (uint32_t i = 0; i < n; ++i) {
        Close();
        Branch(block, *s.cases[i].destination);
      }
      Close();
      return Branch(block, *s.default_case);
    }
    Push(s.input());
    uint32_t t = AcquireTemp(kWasmI32);
    out_->EmitSetLocal(t);
    for (const SwitchOp::Case& c : s.cases) {
      out_->EmitGetLocal(t);
      out_->EmitI32Const(c.value);
      out_->Emit(kExprI32Eq);
      Open(kExprIf);
      Branch(block, *c.destination);
      Close();
    }
    ReleaseTemp(kWasmI32, t);
    Branch(block, *s.default_case);
  }

  // Atomic instructions come in groups of seven, for two sizes of values and
  // five narrower ones in memory.
  void Atomic(WasmOpcode group, MemoryRepresentation rep,
              RegisterRepresentation value, uint32_t offset) {
    bool wide = value == RegisterRepresentation::Word64();
    int size = rep.SizeInBytesLog2();
    int full = wide ? 3 : 2;
    if (size > full) return Fail("atomic representation");
    Memory(Plus(group, size == full ? wide : (wide ? 4 : 2) + size), size,
           offset);
    // They zero-extend.
    if (group != kExprI32AtomicStore && size < full && IsNarrowSigned(rep)) {
      out_->Emit(Plus(wide ? kExprI64SExtendI8 : kExprI32SExtendI8, size));
    }
  }
  static bool IsNarrowSigned(MemoryRepresentation rep) {
    return rep == MemoryRepresentation::Int8() ||
           rep == MemoryRepresentation::Int16() ||
           rep == MemoryRepresentation::Int32();
  }

  void EmitAtomicRMW(const AtomicRMWOp& op) {
    using B = AtomicRMWOp::BinOp;
    if (op.memory_rep.IsCompressibleTagged() ||
        op.base_rep == RegisterRepresentation::Tagged()) {
      return Fail(op.ToString());
    }
    Push(op.base());
    Push(op.index());
    out_->Emit(kExprI32Add);
    WasmOpcode group = kExprI32AtomicCompareExchange;
    if (op.bin_op == B::kCompareExchange) {
      bool wide = op.in_out_rep == RegisterRepresentation::Word64();
      Push(op.expected().value());
      if (op.memory_rep.SizeInBytes() < (wide ? 8 : 4)) {
        uint64_t mask = (uint64_t{1} << (8 * op.memory_rep.SizeInBytes())) - 1;
        wide ? out_->EmitI64Const(mask)
             : out_->EmitI32Const(static_cast<int32_t>(mask));
        out_->Emit(wide ? kExprI64And : kExprI32And);
      }
    } else {
      static_assert(static_cast<int>(B::kExchange) == 5);
      group = Plus(kExprI32AtomicAdd, 7 * static_cast<int>(op.bin_op));
    }
    Push(op.value());
    Atomic(group, op.memory_rep, op.in_out_rep, 0);
  }

  void EmitStoreOperation(const StoreOp& s) {
    uint32_t offset = PushAddress(s.base(), s.index(), s.element_size_log2,
                                  s.offset, s.kind.tagged_base);
    bool barrier = s.write_barrier != WriteBarrierKind::kNoWriteBarrier &&
                   s.write_barrier != WriteBarrierKind::kAssertNoWriteBarrier;
    uint32_t address = 0, value = 0;
    if (barrier) {
      address = AcquireTemp(kWasmI32);
      out_->EmitTeeLocal(address);
    }
    Push(s.value());
    if (barrier) {
      value = AcquireTemp(kWasmI32);
      out_->EmitTeeLocal(value);
    }
    if (s.kind.is_atomic) {
      Atomic(kExprI32AtomicStore, s.stored_rep,
             s.stored_rep.SizeInBytes() == 8 ? RegisterRepresentation::Word64()
                                             : RegisterRepresentation::Word32(),
             offset);
    } else {
      EmitStore(s.stored_rep, offset);
    }
    if (!barrier) return;
    // Most values aren't in a page that anybody tracks pointers to or from.
    out_->EmitGetLocal(value);
    out_->EmitI32Const(1);
    out_->Emit(kExprI32And);
    Open(kExprIf);
    uint32_t object = AcquireTemp(kWasmI32);
    Push(s.base());
    out_->EmitTeeLocal(object);
    out_->EmitI32Const(
        static_cast<int32_t>(~MemoryChunk::GetAlignmentMaskForAssembler()));
    out_->Emit(kExprI32And);
    Load32(kMemoryChunkFlagsOffset);
    out_->EmitI32Const(
        static_cast<int32_t>(MemoryChunk::kPointersFromHereAreInterestingMask));
    out_->Emit(kExprI32And);
    Open(kExprIf);
    out_->EmitGetLocal(object);
    out_->EmitGetLocal(address);
    if (offset) {
      out_->EmitI32Const(offset);
      out_->Emit(kExprI32Add);
    }
    out_->EmitGetLocal(value);
    CallSlot(s.write_barrier == WriteBarrierKind::kEphemeronKeyWriteBarrier
                 ? FunctionSlot(v8_ephemeron_barrier)
                 : FunctionSlot(v8_barrier),
             Signature({}, {kWasmI32, kWasmI32, kWasmI32}));
    Close();
    Close();
    ReleaseTemp(kWasmI32, object);
    ReleaseTemp(kWasmI32, address);
    ReleaseTemp(kWasmI32, value);
  }

  // --- Calls -----------------------------------------------------------------

  // Whether this calls a WebAssembly function or an import, and not a builtin.
  // Those get all their arguments as parameters.
  bool IsWasmCall(const CallOp& op) const {
    switch (op.descriptor->descriptor->kind()) {
      case CallDescriptor::kCallWasmFunction: {
        const ConstantOp* constant = AsConstant(op.callee());
        return !constant ||
               constant->kind != ConstantOp::Kind::kRelocatableWasmStubCall;
      }
      case CallDescriptor::kCallWasmFunctionIndirect:
      case CallDescriptor::kCallWasmImportWrapper:
        return true;
      default:
        break;
    }
    return false;
  }
  int StackArguments(const CallOp& op) const {
    return IsWasmCall(op) ? 0 : StackParameterCount(op.descriptor->descriptor);
  }

  // The type of the C++ function of a builtin, and the registers that its
  // parameters stand for. Call sites may narrow or widen a builtin's own
  // descriptor, and list its parameters in another order.
  struct Callee {
    std::vector<ValueType> parameters, results;
    std::vector<LinkageLocation> locations;
  };
  const FunctionSig* Signature(const Callee& callee) {
    FunctionSig::Builder builder(info_->zone(), callee.results.size(),
                                 callee.parameters.size());
    for (ValueType type : callee.results) builder.AddReturn(type);
    for (ValueType type : callee.parameters) builder.AddParam(type);
    return builder.Get();
  }
  Callee CalleeOf(const CallDescriptor* d, bool with_target) {
    Callee callee;
    for (size_t i = with_target ? 0 : 1; i < d->InputCount(); ++i) {
      if (IsStackInput(d, i)) continue;
      callee.parameters.push_back(TypeOf(d->GetInputType(i).representation()));
      callee.locations.push_back(d->GetInputLocation(i));
    }
    if (d->ReturnCount() == 1) {
      callee.results.push_back(TypeOf(d->GetReturnType(0).representation()));
    } else if (d->ReturnCount() == 2) {
      callee.results.push_back(kWasmI64);
    } else if (d->ReturnCount() > 2) {
      Fail("results");
    }
    return callee;
  }
  Callee BuiltinCallee(Builtin builtin, const CallDescriptor* site) {
    CallInterfaceDescriptor i = Builtins::CallInterfaceDescriptorFor(builtin);
    if (i == CEntryDummyDescriptor{}) return CalleeOf(site, false);
    if (Builtins::HasJSLinkage(builtin)) {
      return CalleeOf(Linkage::GetJSCallDescriptor(info_->zone(), false, 1,
                                                   CallDescriptor::kNoFlags),
                      true);
    }
    return CalleeOf(Linkage::GetStubCallDescriptor(
                        info_->zone(), i, i.GetStackParameterCount(),
                        CallDescriptor::kNoFlags, Operator::kNoProperties),
                    false);
  }

  void EmitRawValues(OpIndex state, bool eager,
                     const std::set<int>* only = nullptr) {
    int i = 0;
    for (int v : RawValues(state, eager)) {
      if (only && !only->count(v)) {
        ++i;
        continue;
      }
      out_->EmitGetLocal(low_);
      out_->EmitGetLocal(variables_[v].local);
      int offset = RawSlot(i++);
      switch (TypeOf(variables_[v].rep).kind()) {
        case wasm::kI32:
          Store32(offset);
          break;
        case wasm::kI64:
          Memory(kExprI64StoreMem, 3, offset);
          break;
        case wasm::kF32:
          Memory(kExprF32StoreMem, 2, offset);
          break;
        case wasm::kF64:
          Memory(kExprF64StoreMem, 3, offset);
          break;
        default:
          UNREACHABLE();
      }
    }
  }

  // Reading f.arguments of an inlined function looks its parameters up in the
  // frame, during the call and without deoptimizing.
  void EmitInlinedParameters(OpIndex index) {
    std::set<int> parameters;
    OpIndex state = index;
    while (true) {
      const FrameStateOp& op = graph_.Get(state).Cast<FrameStateOp>();
      if (!op.inlined) break;
      FrameStateData::Iterator it = op.data->iterator(op.state_values());
      int count = 1 + op.data->frame_state_info.parameter_count();
      for (int i = 0; i < count; ++i) CollectInputs(&it, &parameters);
      state = op.parent_frame_state();
    }
    if (!parameters.empty()) EmitRawValues(index, false, &parameters);
  }
  void CollectInputs(FrameStateData::Iterator* it, std::set<int>* variables) {
    using Instr = FrameStateData::Instr;
    uint32_t id, count = 0;
    CreateArgumentsType arguments;
    switch (it->current_instr()) {
      case Instr::kInput: {
        MachineType type;
        OpIndex input;
        it->ConsumeInput(&type, &input);
        int v = VariableOf(input);
        if (v >= 0) variables->insert(v);
        break;
      }
      case Instr::kUnusedRegister:
        it->ConsumeUnusedRegister();
        break;
      case Instr::kDematerializedObject:
        it->ConsumeDematerializedObject(&id, &count);
        break;
      case Instr::kDematerializedObjectReference:
        it->ConsumeDematerializedObjectReference(&id);
        break;
      case Instr::kDematerializedStringConcat:
        it->ConsumeDematerializedStringConcat(&id);
        count = 2;
        break;
      case Instr::kDematerializedStringConcatReference:
        it->ConsumeDematerializedStringConcatReference(&id);
        break;
      case Instr::kArgumentsElements:
        it->ConsumeArgumentsElements(&arguments);
        break;
      case Instr::kArgumentsLength:
        it->ConsumeArgumentsLength();
        break;
      case Instr::kRestLength:
        it->ConsumeRestLength();
        break;
    }
    for (uint32_t i = 0; i < count; ++i) CollectInputs(it, variables);
  }

  int NewCall(const Operation& op) {
    if (shared_) {
      function_->positions.push_back(
          graph_.source_positions()[graph_.Index(op)]);
    }
    return function_->calls++;
  }

  static constexpr uint32_t kThrown = 3;

  void ReturnCallDeoptimizer() {
    out_->EmitI32Const(FunctionSlot(v8_deoptimize));
    CallIndirect(
        Signature({kWasmI32}, {kWasmI32, kWasmI32, kWasmI32, kWasmI32}), true);
  }

  void EmitEagerDeopt(OpIndex state, const DeoptimizeParameters* parameters) {
    EmitRawValues(state, true);
    std::vector<int> raw = RawValues(state, true);
    out_->EmitI32Const(static_cast<int>(DeoptimizeKind::kEager));
    PatchedConst(Patch::kEager, static_cast<int>(function_->eager.size()));
    out_->EmitI32Const(0);
    out_->EmitI32Const(0);
    ReturnCallDeoptimizer();
    function_->eager.push_back(
        {Translate(state, parameters->feedback(), 0, true,
                   [&](int v) {
                     return RawSlot(static_cast<int>(
                         std::find(raw.begin(), raw.end(), v) - raw.begin()));
                   }),
         BailoutOf(state), parameters->reason(), -1});
  }

  BytecodeOffset BailoutOf(OpIndex state) const {
    return graph_.Get(state)
        .Cast<FrameStateOp>()
        .data->frame_state_info.bailout_id();
  }

  // What the callee and the stack walker need: where the callee's frame begins,
  // from low_, and which call this is.
  void StoreSpAndPc(int sp, int call) {
    ThreadBase();
    out_->EmitGetLocal(low_);
    if (sp) {
      out_->EmitI32Const(sp);
      out_->Emit(kExprI32Add);
    }
    Store32(SpAddress());
    out_->EmitGetLocal(low_);
    PatchedConst(Patch::kCall, call);
    Store32(FromFp(CommonFrameConstants::kCallerPCOffset));
  }

  void EmitCall(const Block& block, const CallOp& op, const Operation* next) {
    const CallDescriptor* d = op.descriptor->descriptor;
    bool c_call = IsPlainC(d);
    const CheckExceptionOp* check =
        next ? next->TryCast<CheckExceptionOp>() : nullptr;
    bool deopt_on_throw =
        op.descriptor->lazy_deopt_on_throw == LazyDeoptOnThrow::kYes;
    std::vector<int> spills = reloads_[&op];
    size_t reloads = spills.size();
    spills.insert(spills.end(), spill_only_[&op].begin(),
                  spill_only_[&op].end());
    int call = -1;
    if (!c_call) {
      call = NewCall(op);
      for (size_t i = 0; i < spills.size(); ++i) {
        out_->EmitGetLocal(low_);
        out_->EmitGetLocal(variables_[spills[i]].local);
        Store32(SpillSlot(static_cast<int>(i)));
      }
      bool wasm_call = IsWasmCall(op);
      int sp =
          SpillSlot(static_cast<int>(spills.size()) + StackArguments(op) - 1);
      for (size_t i = 0; i < op.arguments().size(); ++i) {
        if (wasm_call || !IsStackInput(d, i + 1)) continue;
        out_->EmitGetLocal(low_);
        Push(op.arguments()[i]);
        Store32(sp + 4 * StackSlot(d, i + 1));
      }
      StoreSpAndPc(sp, call);
    }
    // Before the call, since a catch block may be written inside of it.
    int exit = static_cast<int>(function_->lazy.size());
    if (!c_call && op.HasFrameState()) {
      std::vector<int> raw = RawValues(op.frame_state().value(), false);
      OpIndex state = op.frame_state().value();
      const FrameStateInfo& info =
          graph_.Get(state).Cast<FrameStateOp>().data->frame_state_info;
      size_t results =
          info.state_combine().IsOutputIgnored() ? 0 : op.results_rep().size();
      function_->lazy.push_back(
          {Translate(state, FeedbackSource(), static_cast<int>(results), false,
                     [&](int v) {
                       if (!IsTagged(v)) {
                         return RawSlot(static_cast<int>(
                             std::find(raw.begin(), raw.end(), v) -
                             raw.begin()));
                       }
                       return SpillSlot(static_cast<int>(
                           std::find(spills.begin(), spills.end(), v) -
                           spills.begin()));
                     }),
           BailoutOf(state), DeoptimizeReason::kUnknown, call});
    }
    if (!c_call && op.HasFrameState()) {
      EmitInlinedParameters(op.frame_state().value());
    }
    bool handler = check || deopt_on_throw;
    if (handler) {
      StoreRawSize(true);
      Open(kExprBlock);
      Open(kExprTry);  // try
      EmitCallInstruction(op, d);
      out_->EmitWithU32V(kExprBr, 1);
      out_->Emit(kExprCatchAll);
      out_->EmitGetLocal(low_);
      out_->EmitI32Const(FromFp(0));
      out_->Emit(kExprI32Add);
      CallSlot(FunctionSlot(v8_handles), Signature({kWasmI32}, {kWasmI32}));
      out_->Emit(kExprI32Eqz);
      Open(kExprIf);
      out_->EmitWithU32V(kExprRethrow, 1);
      Close();
      Close();
      out_->EmitGetLocal(native_sp_);
      CallSlot(FunctionSlot(v8_set_native_sp), Signature({}, {kWasmI32}));
      SetFp();
      StoreRawSize(false);
      CallSlot(FunctionSlot(v8_take_exception), Signature({kWasmI32}, {}));
      out_->EmitSetLocal(exception_);
      if (deopt_on_throw) {
        EmitLazyDeopt(op, exit, exception_, exception_, kThrown);
      } else {
        if (op.HasFrameState()) {
          EmitLazyCheck(op, call, exit, exception_, exception_, kThrown);
        }
        EmitReloads(spills, reloads);
        Branch(block, *check->catch_block);
      }
      Close();
      StoreRawSize(false);
    } else {
      EmitCallInstruction(op, d);
    }
    if (c_call) return;
    if (op.HasFrameState()) {
      auto result = [&](size_t i) {
        if (i >= op.results_rep().size()) return exception_;
        // The deoptimizer takes only words. Other results come from
        // WebAssembly, which JavaScript doesn't call directly here: see
        // turbo_inline_js_wasm_calls.
        CHECK_EQ(TypeOf(op.results_rep()[i]), kWasmI32);
        return LocalOf(op, static_cast<int>(i));
      };
      EmitLazyCheck(op, call, exit, result(0), result(1),
                    static_cast<uint32_t>(DeoptimizeKind::kLazy));
    }
    EmitReloads(spills, reloads);
  }

  void EmitReloads(const std::vector<int>& spills, size_t count) {
    for (size_t i = 0; i < count; ++i) {
      out_->EmitGetLocal(low_);
      Load32(SpillSlot(static_cast<int>(i)));
      out_->EmitSetLocal(variables_[spills[i]].local);
    }
  }

  // If V8 has deoptimized the function during the call, it has changed the pc
  // in the frame to the one of the exit.
  void EmitLazyCheck(const CallOp& op, int call, int exit, uint32_t r0,
                     uint32_t r1, uint32_t kind) {
    out_->EmitGetLocal(low_);
    Load32(FromFp(CommonFrameConstants::kCallerPCOffset));
    PatchedConst(Patch::kCall, call);
    out_->Emit(kExprI32Ne);
    Open(kExprIf);
    EmitLazyDeopt(op, exit, r0, r1, kind);
    Close();
  }
  void EmitLazyDeopt(const CallOp& op, int exit, uint32_t r0, uint32_t r1,
                     uint32_t kind) {
    EmitRawValues(op.frame_state().value(), false);
    out_->EmitI32Const(kind);
    PatchedConst(Patch::kLazy, exit);
    out_->EmitGetLocal(r0);
    out_->EmitGetLocal(r1);
    ReturnCallDeoptimizer();
  }

  // Pushes the arguments of a call to a WebAssembly function or an import, and
  // its table slot. The code pointer table has that once the function is
  // loaded, and an address in V8's jump table or of its code until then.
  template <typename Op1>
  const FunctionSig* PushWasmCall(const Op1& op, const CallDescriptor* d) {
    if (shared_) {
      out_->EmitGetLocal(0);
    } else {
      out_->EmitI32Const(info_->wasm().sp_address - ThreadOffset(&v8_sp));
    }
    for (OpIndex argument : op.arguments()) Push(argument);
    uint32_t entry = AcquireTemp(kWasmI32), slot = AcquireTemp(kWasmI32);
    const ConstantOp* constant = AsConstant(op.callee());
    if (constant && constant->kind == ConstantOp::Kind::kRelocatableWasmCall) {
      PatchedConst(Patch::kEntry, static_cast<int>(constant->integral()));
    } else {
      Push(op.callee());
      out_->EmitI32Const(base::bits::WhichPowerOfTwo(
          WasmCodePointer::kWasmCodePointerTableEntrySize));
      out_->Emit(kExprI32Shl);
      if (Address base =
              ExternalReference::wasm_code_pointer_table().address()) {
        out_->EmitI32Const(static_cast<int32_t>(base));
        out_->Emit(kExprI32Add);
      }
    }
    out_->EmitTeeLocal(entry);
    Load32(0);
    out_->EmitTeeLocal(slot);
    out_->EmitI32Const(wasm_chunk::kFirstCodeAddress);
    out_->Emit(kExprI32GeU);
    Open(kExprIf);
    out_->EmitGetLocal(entry);
    CallSlot(FunctionSlot(wasm::LoadWasmCode),
             Signature({kWasmI32}, {kWasmI32}));
    out_->EmitSetLocal(slot);
    Close();
    out_->EmitGetLocal(slot);
    ReleaseTemp(kWasmI32, entry);
    ReleaseTemp(kWasmI32, slot);
    return SharedSignature(d, op.arguments().size());
  }

  void EmitTailCall(const TailCallOp& op) {
    const CallDescriptor* d = op.descriptor->descriptor;
    if (!shared_ || !d->IsAnyWasmFunctionCall()) return Fail(op.ToString());
    const FunctionSig* type = PushWasmCall(op, d);
    Leave();
    CallIndirect(type, true);
  }

  void EmitTrapIf(const TrapIfOp& op) {
    Push(op.condition());
    if (op.negated) out_->Emit(kExprI32Eqz);
    Open(kExprIf);
    int call = NewCall(op);
    Builtin builtin = static_cast<Builtin>(op.trap_id);
    if (shared_) {
      ThreadBase();
      out_->EmitGetLocal(low_);
      out_->EmitI32Const(call);
      out_->EmitI32Const(static_cast<int32_t>(CppBuiltinStart(builtin)));
      if (!trap_function_) {
        trap_function_ = module_->AddFunction(
            Signature({}, {kWasmI32, kWasmI32, kWasmI32, kWasmI32}));
      }
      PatchedIndex(kExprCallFunction, Patch::kFunction,
                   trap_function_->func_index());
    } else {
      StoreSpAndPc(SpillSlot(-1), call);
      Callee callee = BuiltinCallee(builtin, nullptr);
      for (size_t i = 0; i < callee.parameters.size(); ++i)
        out_->EmitI32Const(0);
      out_->EmitI32Const(static_cast<int32_t>(CppBuiltinStart(builtin)));
      CallIndirect(Signature(callee));
    }
    out_->Emit(kExprUnreachable);
    Close();
  }

  // A function can have thousands of traps, so what they have in common is in a
  // second one: (thread base, low_, number of the call, function of the
  // builtin).
  void WriteTrapFunction() {
    out_ = trap_function_;
    out_->EmitGetLocal(0);
    out_->EmitGetLocal(1);
    out_->EmitI32Const(SpillSlot(-1));
    out_->Emit(kExprI32Add);
    Store32(SpAddress());
    out_->EmitGetLocal(1);
    PatchedConst(Patch::kCall, 0);
    out_->EmitGetLocal(2);
    out_->EmitI32Const(kPcSize);
    out_->Emit(kExprI32Mul);
    out_->Emit(kExprI32Add);
    Store32(FromFp(CommonFrameConstants::kCallerPCOffset));
    // They all have the same signature.
    Callee callee = BuiltinCallee(Builtin::kThrowWasmTrapUnreachable, nullptr);
    for (size_t i = 0; i < callee.parameters.size(); ++i) out_->EmitI32Const(0);
    out_->EmitGetLocal(3);
    CallIndirect(Signature(callee));
    out_->Emit(kExprUnreachable);
    out_->Emit(kExprEnd);
  }

  // Nothing else can run a WebAssembly function, so one that can't be compiled
  // throws when it is called.
  void WriteThrowingFunction() {
    function_ = std::make_unique<WasmFunction>(info_->zone());
    AddFunction();
    failed_ = catches_ = false;
    raw_size_ = 8;
    frame_size_ =
        CommonFrameConstants::kFixedFrameSizeAboveFp - raw_base_ + raw_size_;
    function_->stack_slots = frame_size_ / 4;
    function_->positions.push_back(SourcePosition::Unknown());
    function_->calls = 1;
    EmitPrologue();
    StoreSpAndPc(0, 0);
    out_->EmitI32Const(FunctionSlot(wasm::ThrowCantCompile));
    out_->EmitI32Const(0);
    out_->EmitGetLocal(1);
    Load32(WasmTrustedInstanceData::kNativeContextOffset - kHeapObjectTag);
    CallSlot(static_cast<uint32_t>(CppBuiltinStart(Builtin::kWasmCEntry)),
             Signature({kWasmI32}, {kWasmI32, kWasmI32, kWasmI32}));
    out_->Emit(kExprUnreachable);
    out_->Emit(kExprEnd);
    WriteModule();
  }

  // Of code that threads share: the thread base comes first.
  const FunctionSig* SharedSignature(const CallDescriptor* d,
                                     size_t parameter_count) {
    FunctionSig::Builder builder(info_->zone(), d->ReturnCount(),
                                 parameter_count + 1);
    builder.AddParam(kWasmI32);
    for (size_t i = 0; i < parameter_count; ++i) {
      builder.AddParam(TypeOf(d->GetParameterType(i).representation()));
    }
    for (size_t i = 0; i < d->ReturnCount(); ++i) {
      builder.AddReturn(TypeOf(d->GetReturnType(i).representation()));
    }
    return builder.Get();
  }

  // The builtin that a call's target stands for.
  Builtin BuiltinOf(OpIndex callee, const CallDescriptor* d) {
    Builtin builtin = Builtin::kNoBuiltinId;
    const ConstantOp* constant = AsConstant(callee);
    if (!constant) return builtin;
    if (constant->kind == ConstantOp::Kind::kHeapObject) {
      isolate_->builtins()->IsBuiltinHandle(constant->handle(), &builtin);
    } else if (constant->kind == ConstantOp::Kind::kRelocatableWasmStubCall) {
      builtin = static_cast<Builtin>(constant->integral());
    } else if (d->kind() == CallDescriptor::kCallBuiltinPointer) {
      if (constant->kind == ConstantOp::Kind::kSmi) {
        builtin = static_cast<Builtin>(constant->smi().value());
      } else if (constant->kind == ConstantOp::Kind::kWord32) {
        builtin = static_cast<Builtin>(
            Tagged<Smi>(static_cast<Address>(constant->word32())).value());
      }
    }
    return builtin;
  }

  void EmitCallInstruction(const CallOp& op, const CallDescriptor* d) {
    if (IsWasmCall(op)) {
      CallIndirect(PushWasmCall(op, d));
      for (size_t i = d->ReturnCount(); i-- > 0;) {
        Set2(op, static_cast<int>(i));
      }
      return;
    }
    Builtin builtin = BuiltinOf(op.callee(), d);
    bool with_target = d->IsJSFunctionCall();
    Callee callee = builtin != Builtin::kNoBuiltinId ? BuiltinCallee(builtin, d)
                                                     : CalleeOf(d, with_target);
    if (IsPlainC(d) && d->ReturnCount() == 0) callee.results = {kWasmI32};
    if (IsPlainC(d)) {
      for (OpIndex argument : op.arguments()) Push(argument);
    } else {
      for (size_t p = 0; p < callee.parameters.size(); ++p) {
        bool found = false;
        for (size_t i = with_target ? 0 : 1; i < d->InputCount() && !found;
             ++i) {
          if (IsStackInput(d, i) ||
              d->GetInputLocation(i) != callee.locations[p]) {
            continue;
          }
          found = true;
          Push(i == 0 ? op.callee() : op.arguments()[i - 1]);
        }
        if (!found) {
          if (callee.parameters[p] != kWasmI32) return Fail("missing argument");
          out_->EmitI32Const(0);
        }
      }
    }
    if (builtin != Builtin::kNoBuiltinId) {
      out_->EmitI32Const(static_cast<int32_t>(CppBuiltinStart(builtin)));
    } else {
      switch (d->kind()) {
        case CallDescriptor::kCallCodeObject:
          Push(op.callee());
          Load32(Code::kInstructionStartOffset - kHeapObjectTag);
          break;
        case CallDescriptor::kCallAddress:
          Push(op.callee());
          break;
        case CallDescriptor::kCallJSFunction: {
          // The entry point in the dispatch table.
          Push(op.callee());
          Load32(JSFunction::kDispatchHandleOffset - kHeapObjectTag);
          out_->EmitI32Const(kJSDispatchTableEntrySizeLog2);
          out_->Emit(kExprI32Shl);
          uint32_t base = static_cast<uint32_t>(
              shared_ ? GetPlatformVirtualAddressSpace()->base()
                      : isolate_->js_dispatch_table_base_address());
          Load32(base + JSDispatchEntry::kEntrypointOffset);
          break;
        }
        default:
          return Fail(std::string("call to ") + d->debug_name());
      }
    }
    CallIndirect(Signature(callee));
    size_t results = op.results_rep().size();
    if (callee.results.empty()) {
      for (size_t i = 0; i < results; ++i) {
        out_->EmitI32Const(0);
        Set2(op, static_cast<int>(i));
      }
    } else if (results == 0) {
      out_->Emit(kExprDrop);
    } else if (results == 2) {
      if (callee.results[0] != kWasmI64) return Fail("results");
      SetPair(LocalOf(op, 0), LocalOf(op, 1));
    } else {
      if (callee.results[0] == kWasmI64 &&
          op.results_rep()[0] != RegisterRepresentation::Word64()) {
        out_->Emit(kExprI32ConvertI64);
      }
      Set2(op);
    }
  }

  // --- Deoptimization data ---------------------------------------------------

  int Literal(DeoptimizationLiteral literal) {
    auto& all = function_->literals;
    for (size_t i = 0; i < all.size(); ++i) {
      if (all[i] == literal) return static_cast<int>(i);
    }
    all.push_back(literal);
    return static_cast<int>(all.size()) - 1;
  }
  int ProtectedLiteral(IndirectHandle<TrustedObject> object) {
    auto& all = function_->protected_literals;
    for (size_t i = 0; i < all.size(); ++i) {
      if (all[i].equals(object)) return static_cast<int>(i);
    }
    all.push_back(object);
    return static_cast<int>(all.size()) - 1;
  }

  void DefineFunctionLiterals() {
    for (OptimizedCompilationInfo::InlinedFunctionHolder& inlined :
         info_->inlined_functions()) {
      if (!inlined.shared_info.equals(info_->shared_info())) {
        inlined.RegisterInlinedFunctionId(
            Literal(DeoptimizationLiteral(inlined.shared_info)));
      }
    }
    function_->inlined_functions = static_cast<int>(function_->literals.size());
    if (info_->has_bytecode_array()) ProtectedLiteral(info_->bytecode_array());
    for (OptimizedCompilationInfo::InlinedFunctionHolder& inlined :
         info_->inlined_functions()) {
      ProtectedLiteral(inlined.bytecode_array);
    }
  }

  int CountFrames(OpIndex state, bool only_js) const {
    int count = 0;
    for (;;) {
      const FrameStateOp& op = graph_.Get(state).Cast<FrameStateOp>();
      if (!only_js || FrameStateFunctionInfo::IsJSFunctionType(
                          op.data->frame_state_info.type())) {
        ++count;
      }
      if (!op.inlined) return count;
      state = op.parent_frame_state();
    }
  }

  // Objects that escape analysis removed have ids in the graph, and are
  // numbered in the order they appear in the translation.
  struct Objects {
    std::map<uint32_t, int> objects, strings;
    int next = 0;
  };

  template <typename F>
  int Translate(OpIndex state, const FeedbackSource& feedback, int results,
                bool eager, F offset_of) {
    FrameTranslationBuilder& t = function_->translations;
    int index =
        t.BeginTranslation(CountFrames(state, false), CountFrames(state, true),
                           feedback.IsValid());
    if (feedback.IsValid()) {
      t.AddUpdateFeedback(Literal(DeoptimizationLiteral(feedback.vector)),
                          feedback.slot.ToInt());
    }
    Objects objects;
    TranslateFrame(state, results, eager, &objects, offset_of);
    return index;
  }

  template <typename F>
  void TranslateFrame(OpIndex index, int results, bool eager, Objects* objects,
                      F offset_of) {
    FrameTranslationBuilder& t = function_->translations;
    const FrameStateOp& state = graph_.Get(index).Cast<FrameStateOp>();
    // Outer frames come first.
    if (state.inlined) {
      TranslateFrame(state.parent_frame_state(), results, eager, objects,
                     offset_of);
    }
    const FrameStateInfo& info = state.data->frame_state_info;
    IndirectHandle<SharedFunctionInfo> shared;
    if (!info.shared_info().ToHandle(&shared)) shared = info_->shared_info();
    int literal = Literal(DeoptimizationLiteral(shared));
    unsigned parameters = info.parameter_count();
    bool has_closure = true;
    switch (info.type()) {
      case FrameStateType::kUnoptimizedFunction: {
        bool poke = !eager && !info.state_combine().IsOutputIgnored();
        t.BeginInterpretedFrame(
            info.bailout_id(), literal,
            ProtectedLiteral(info.bytecode_array().ToHandleChecked()),
            info.local_count(),
            poke ? static_cast<int>(info.state_combine().GetOffsetToPokeAt())
                 : 0,
            poke ? results : 0);
        break;
      }
      case FrameStateType::kInlinedExtraArguments:
        t.BeginInlinedExtraArguments(
            literal, parameters,
            info.bytecode_array().ToHandleChecked()->parameter_count());
        break;
      case FrameStateType::kConstructCreateStub:
        t.BeginConstructCreateStubFrame(literal, parameters);
        break;
      case FrameStateType::kConstructInvokeStub:
        t.BeginConstructInvokeStubFrame(literal);
        has_closure = false;
        break;
      case FrameStateType::kBuiltinContinuation:
        t.BeginBuiltinContinuationFrame(info.bailout_id(), literal, parameters);
        break;
      case FrameStateType::kJavaScriptBuiltinContinuation:
        t.BeginJavaScriptBuiltinContinuationFrame(info.bailout_id(), literal,
                                                  parameters);
        break;
      case FrameStateType::kJavaScriptBuiltinContinuationWithCatch:
        t.BeginJavaScriptBuiltinContinuationWithCatchFrame(info.bailout_id(),
                                                           literal, parameters);
        break;
      default:
        return Fail("frame state");
    }
    bool has_context = info.type() != FrameStateType::kInlinedExtraArguments;
    FrameStateData::Iterator it = state.data->iterator(state.state_values());
    auto one = [&](bool wanted) {
      if (wanted) return TranslateValue(&it, objects, offset_of);
      MachineType type;
      OpIndex input;
      it.ConsumeInput(&type, &input);
    };
    one(has_closure);
    for (unsigned i = 0; i < parameters; ++i) one(true);
    one(has_context);
    for (int i = 0; i < info.local_count() + info.stack_count(); ++i) one(true);
  }

  template <typename F>
  void TranslateValue(FrameStateData::Iterator* it, Objects* objects,
                      F offset_of) {
    using Instr = FrameStateData::Instr;
    FrameTranslationBuilder& t = function_->translations;
    auto reference = [&](std::map<uint32_t, int>& ids, uint32_t id) {
      auto found = ids.find(id);
      int number = objects->next++;
      if (found == ids.end()) {
        ids[id] = number;
        return false;
      }
      t.DuplicateObject(found->second);
      return true;
    };
    uint32_t id, count;
    switch (it->current_instr()) {
      case Instr::kUnusedRegister:
        it->ConsumeUnusedRegister();
        return t.StoreOptimizedOut();
      case Instr::kInput: {
        MachineType type;
        OpIndex input;
        it->ConsumeInput(&type, &input);
        return TranslateInput(type, input, offset_of);
      }
      case Instr::kDematerializedObject:
        it->ConsumeDematerializedObject(&id, &count);
        if (reference(objects->objects, id)) return;
        t.BeginCapturedObject(static_cast<int>(count));
        for (uint32_t i = 0; i < count; ++i) {
          TranslateValue(it, objects, offset_of);
        }
        return;
      case Instr::kDematerializedObjectReference:
        it->ConsumeDematerializedObjectReference(&id);
        CHECK(reference(objects->objects, id));
        return;
      case Instr::kDematerializedStringConcat:
        it->ConsumeDematerializedStringConcat(&id);
        if (reference(objects->strings, id)) return;
        t.StringConcat();
        TranslateValue(it, objects, offset_of);
        return TranslateValue(it, objects, offset_of);
      case Instr::kDematerializedStringConcatReference:
        it->ConsumeDematerializedStringConcatReference(&id);
        CHECK(reference(objects->strings, id));
        return;
      case Instr::kArgumentsElements: {
        CreateArgumentsType type;
        it->ConsumeArgumentsElements(&type);
        ++objects->next;
        return t.ArgumentsElements(type);
      }
      case Instr::kArgumentsLength:
        it->ConsumeArgumentsLength();
        return t.ArgumentsLength();
      case Instr::kRestLength:
        it->ConsumeRestLength();
        return t.RestLength();
    }
  }

  void TranslateLiteral(DeoptimizationLiteral literal) {
    FrameTranslationBuilder& t = function_->translations;
    if (literal.kind() == DeoptimizationLiteralKind::kObject &&
        literal.object().equals(info_->closure()) &&
        info_->function_context_specializing()) {
      return t.StoreJSFrameFunction();
    }
    t.StoreLiteral(Literal(literal));
  }

  template <typename F>
  void TranslateInput(MachineType type, OpIndex input, F offset_of) {
    FrameTranslationBuilder& t = function_->translations;
    MachineRepresentation rep = type.representation();
    if (rep == MachineRepresentation::kNone) return t.StoreOptimizedOut();
    const Operation& op = graph_.Get(Resolve(input).first);
    const ConstantOp* constant = op.TryCast<ConstantOp>();
    if (const TaggedBitcastOp* bitcast = op.TryCast<TaggedBitcastOp>()) {
      constant = AsConstant(bitcast->input());
      if (constant && constant->kind != ConstantOp::Kind::kWord32) {
        constant = nullptr;
      }
    }
    if (constant) {
      using K = ConstantOp::Kind;
      switch (constant->kind) {
        case K::kSmi:
        case K::kWord32: {
          uint32_t word = constant->kind == K::kSmi
                              ? static_cast<uint32_t>(constant->smi().ptr())
                              : constant->word32();
          if (IsAnyTagged(rep)) {
            return TranslateLiteral(DeoptimizationLiteral(static_cast<double>(
                Tagged<Smi>(static_cast<Address>(word)).value())));
          }
          if (rep == MachineRepresentation::kBit) {
            return TranslateLiteral(
                DeoptimizationLiteral(IndirectHandle<Object>(
                    isolate_->factory()->ToBoolean(word != 0))));
          }
          return TranslateLiteral(DeoptimizationLiteral(
              type == MachineType::Uint32()
                  ? static_cast<double>(word)
                  : static_cast<double>(static_cast<int32_t>(word))));
        }
        case K::kNumber:
          return TranslateLiteral(
              DeoptimizationLiteral(constant->number().get_scalar()));
        case K::kFloat32:
          return TranslateLiteral(DeoptimizationLiteral(
              static_cast<double>(constant->float32().get_scalar())));
        case K::kFloat64:
          if (type == MachineType::HoleyFloat64() &&
              constant->float64().get_bits() == kHoleNanInt64) {
            return TranslateLiteral(DeoptimizationLiteral::HoleNaN());
          }
          return TranslateLiteral(
              DeoptimizationLiteral(constant->float64().get_scalar()));
        case K::kHeapObject:
        case K::kTrustedHeapObject: {
          RootIndex root;
          if (!IsAnyTagged(rep) || (isolate_->roots_table().IsRootHandle(
                                        constant->handle(), &root) &&
                                    root == RootIndex::kOptimizedOut)) {
            return t.StoreOptimizedOut();
          }
          return TranslateLiteral(DeoptimizationLiteral(
              IndirectHandle<Object>(constant->handle())));
        }
        default:
          return Fail("literal " + op.ToString());
      }
    }
    int v = VariableOf(input);
    if (v < 0) return Fail("state value " + op.ToString());
    int slot = TranslationSlot(offset_of(v));
    if (rep == MachineRepresentation::kBit) return t.StoreBoolStackSlot(slot);
    if (rep == MachineRepresentation::kFloat32) {
      return t.StoreFloatStackSlot(slot);
    }
    if (rep == MachineRepresentation::kFloat64) {
      if (type.semantic() == MachineSemantic::kHoleyFloat64) {
        return t.StoreHoleyDoubleStackSlot(slot);
      }
      return t.StoreDoubleStackSlot(slot);
    }
    if (type == MachineType::Int8() || type == MachineType::Int16() ||
        type == MachineType::Int32()) {
      return t.StoreInt32StackSlot(slot);
    }
    if (type == MachineType::Uint8() || type == MachineType::Uint16() ||
        type == MachineType::Uint32()) {
      return t.StoreUint32StackSlot(slot);
    }
    if (type == MachineType::SignedBigInt64()) {
      return t.StoreSignedBigInt64StackSlot(slot);
    }
    if (type == MachineType::UnsignedBigInt64()) {
      return t.StoreUnsignedBigInt64StackSlot(slot);
    }
    if (rep != MachineRepresentation::kTagged) return Fail("state value");
    t.StoreStackSlot(slot);
  }

  // --- The module ------------------------------------------------------------

  // Starts a module with this function, which gets the table slot.
  void AddFunction() {
    module_ = info_->zone()->New<wasm::WasmModuleBuilder>(info_->zone());
    trap_function_ = nullptr;
    out_ = module_->AddFunction(
        shared_
            ? SharedSignature(descriptor_, WasmParameterCount(descriptor_))
            : Signature({kWasmI32}, {kWasmI32, kWasmI32, kWasmI32, kWasmI32}));
  }
  void WriteModule() {
    if (trap_function_) WriteTrapFunction();
    ZoneVector<size_t> code_offsets(info_->zone());
    wasm_chunk::WriteModule(module_, &function_->module, &code_offsets);
    for (Patch& p : function_->patches) p.position += code_offsets[p.function];
  }

  // Whether this is a JavaScript function, and whether it is one that threads
  // share. JavaScript can also call wrappers of WebAssembly functions, which
  // belong to an isolate but have the frame of a stub.
  bool js_linkage_, shared_;
  int raw_base_;  // Where the size of the raw part is, from fp.

  OptimizedCompilationInfo* info_;
  Isolate* isolate_;
  Graph& graph_;
  const CallDescriptor* descriptor_;
  std::unique_ptr<WasmFunction> function_;
  bool failed_ = false;
  std::string why_;

  std::vector<Variable> variables_;
  std::vector<int> first_variable_;
  std::vector<int> uses_;
  std::vector<bool> folded_;
  std::vector<std::vector<int>> live_in_;  // Of each block.
  // What each call has to reload, and what it only stores for the deoptimizer.
  std::map<const Operation*, std::vector<int>> reloads_, spill_only_;

  int stack_slot_bytes_ = 0;
  std::map<uint32_t, int> stack_slots_;
  int raw_size_ = 0;
  int frame_size_ = 0;

  wasm::WasmModuleBuilder* module_ = nullptr;
  wasm::WasmFunctionBuilder* out_ = nullptr;  // The function being written.
  // A second one, which all traps call.
  wasm::WasmFunctionBuilder* trap_function_ = nullptr;
  std::map<ValueTypeCode, std::vector<uint32_t>> free_temps_;
  uint32_t low_ = 0, parent_fp_ = 0, exception_ = 0, native_sp_ = 0;
  bool catches_ = false;
  std::vector<Label> labels_;
  int depth_ = 0;
};

DirectHandle<DeoptimizationData> NewDeoptimizationData(
    Isolate* isolate, OptimizedCompilationInfo* info, WasmFunction* f,
    int deopt_start) {
  int count = static_cast<int>(f->eager.size() + f->lazy.size());
  if (count == 0 && !info->is_osr()) return DeoptimizationData::Empty(isolate);
  Factory* factory = isolate->factory();
  DirectHandle<DeoptimizationData> data =
      DeoptimizationData::New(isolate, count);
  DirectHandle<DeoptimizationFrameTranslation> translations =
      f->translations.ToFrameTranslation(
          isolate->main_thread_local_isolate()->factory());
  data->SetFrameTranslation(*translations);
  data->SetInlinedFunctionCount(Smi::FromInt(f->inlined_functions));
  data->SetOptimizationId(Smi::FromInt(info->optimization_id()));
  data->SetDeoptExitStart(Smi::FromInt(deopt_start));
  data->SetEagerDeoptCount(Smi::FromInt(static_cast<int>(f->eager.size())));
  data->SetLazyDeoptCount(Smi::FromInt(static_cast<int>(f->lazy.size())));
  data->SetWrappedSharedFunctionInfo(
      *factory->NewSharedFunctionInfoWrapper(info->shared_info()));

  DirectHandle<ProtectedDeoptimizationLiteralArray> protected_literals =
      factory->NewProtectedFixedArray(
          static_cast<int>(f->protected_literals.size()));
  for (size_t i = 0; i < f->protected_literals.size(); ++i) {
    protected_literals->set(static_cast<int>(i), *f->protected_literals[i]);
  }
  data->SetProtectedLiteralArray(*protected_literals);
  DirectHandle<DeoptimizationLiteralArray> literals =
      factory->NewDeoptimizationLiteralArray(
          static_cast<int>(f->literals.size()));
  for (size_t i = 0; i < f->literals.size(); ++i) {
    DirectHandle<Object> object = f->literals[i].Reify(isolate);
    literals->set(static_cast<int>(i), *object);
  }
  data->SetLiteralArray(*literals);
  const auto& inlined = info->inlined_functions();
  DirectHandle<TrustedPodArray<InliningPosition>> positions =
      TrustedPodArray<InliningPosition>::New(isolate,
                                             static_cast<int>(inlined.size()));
  for (size_t i = 0; i < inlined.size(); ++i) {
    positions->set(static_cast<int>(i), inlined[i].position);
  }
  data->SetInliningPositions(*positions);
  data->SetOsrBytecodeOffset(Smi::FromInt(info->osr_offset().ToInt()));
  data->SetOsrPcOffset(Smi::FromInt(info->is_osr() ? 0 : -1));
  int id = 0;
  for (const std::vector<Exit>* exits : {&f->eager, &f->lazy}) {
    for (const Exit& exit : *exits) {
      data->SetBytecodeOffset(id, exit.bailout);
      data->SetTranslationIndex(id, Smi::FromInt(exit.translation));
      data->SetPc(id, Smi::FromInt(exit.call < 0
                                       ? -1
                                       : kCallPcs + (exit.call + 1) * kPcSize));
      ++id;
    }
  }
  return data;
}

}  // namespace

void PrepareWasmFunction(OptimizedCompilationInfo* info) {
  info->wasm().sp_address =
      static_cast<uint32_t>(reinterpret_cast<uintptr_t>(&v8_sp));
  info->wasm().fp_address =
      static_cast<uint32_t>(reinterpret_cast<uintptr_t>(&v8_fp));
}

bool WriteWasmFunction(PipelineData* data, const CallDescriptor* descriptor) {
  OptimizedCompilationInfo* info = data->info();
  UnparkedScopeIfNeeded unparked_scope(data->broker());
  AllowHandleDereference allow_handle_dereference;
  info->wasm().function = WasmWriter(data, descriptor).Write();
  if (info->wasm().function) return true;
  info->AbortOptimization(BailoutReason::kTurbofanCodeGenerationFailed);
  return false;
}

MaybeIndirectHandle<Code> FinishWasmFunction(PipelineData* data) {
  Isolate* isolate = data->isolate();
  OptimizedCompilationInfo* info = data->info();
  std::unique_ptr<WasmFunction> f(
      static_cast<WasmFunction*>(info->wasm().function.release()));
  if (!f) return {};

  // The instruction stream.
  Zone zone(isolate->allocator(), ZONE_NAME);
  int calls = std::max(f->calls, 1);
  int deopt_start = kCallPcs + kPcSize * (calls + 1);
  int exits = static_cast<int>(f->eager.size() + f->lazy.size());
  AssemblerOptions options = AssemblerOptions::Default(isolate);
  MacroAssembler masm(isolate, options, CodeObjectRequired::kNo);
  SafepointTableBuilder safepoints(&zone);
  {
    v8::internal::Assembler::BlockConstPoolScope no_pool(&masm);
    masm.dd(0);
    masm.dd(0);
    for (int i = 0; i < calls; ++i) {
      masm.nop();
      safepoints.DefineSafepoint(&masm);
    }
    masm.nop();
    // The pc of a call is that of the instruction after it.
    int id = 0;
    for (const std::vector<Exit>* list : {&f->eager, &f->lazy}) {
      for (const Exit& exit : *list) {
        masm.RecordDeoptReason(exit.reason, 0, SourcePosition::Unknown(), id++);
        masm.nop();
        masm.nop();
      }
    }
    CHECK_EQ(masm.pc_offset(), deopt_start + exits * 2 * kInstrSize);
  }
  for (const WasmFunction::Constant& constant : f->constants) {
    masm.Move(r0, constant.object.is_null()
                      ? Cast<HeapObject>(
                            isolate->factory()->NewNumber<AllocationType::kOld>(
                                constant.number))
                      : constant.object);
  }
  masm.CheckConstPool(true, false);
  int from = 0;
  for (size_t i = 0; i < f->lazy.size(); ++i) {
    int id = static_cast<int>(f->eager.size() + i);
    from = safepoints.UpdateDeoptimizationInfo(
        kCallPcs + kPcSize * (f->lazy[i].call + 1),
        deopt_start + id * 2 * kInstrSize, from, id);
  }
  safepoints.Emit(&masm, f->stack_slots);
  CodeDesc desc;
  masm.GetCode(isolate->main_thread_local_isolate(), &desc, &safepoints,
               v8::internal::Assembler::kNoHandlerTable);

  Factory::CodeBuilder builder(isolate, desc, info->code_kind());
  builder.set_inlined_bytecode_size(info->inlined_bytecode_size())
      .set_parameter_count(f->parameters)
      .set_empty_source_position_table()
      .set_is_turbofanned()
      .set_stack_slots(f->stack_slots)
      .set_osr_offset(info->osr_offset())
      .set_deoptimization_data(indirect_handle(
          NewDeoptimizationData(isolate, info, f.get(), deopt_start), isolate));
  if (info->function_context_specializing()) {
    builder.set_is_context_specialized();
  }
  IndirectHandle<Code> code;
  if (!builder.TryBuild().ToHandle(&code)) return {};

  uint32_t start = static_cast<uint32_t>(code->instruction_start());
  std::vector<uint32_t> constants;
  for (RelocIterator it(*code,
                        RelocInfo::ModeMask(RelocInfo::FULL_EMBEDDED_OBJECT));
       !it.done(); it.next()) {
    constants.push_back(
        static_cast<uint32_t>(it.rinfo()->constant_pool_entry_address()));
  }
  CHECK_EQ(constants.size(), f->constants.size());
  for (const Patch& p : f->patches) {
    uint32_t value = start;
    switch (p.kind) {
      case Patch::kCall:
        value += kCallPcs + kPcSize * (p.index + 1);
        break;
      case Patch::kEager:
        value += deopt_start + (p.index + 1) * 2 * kInstrSize;
        break;
      case Patch::kLazy:
        value +=
            deopt_start +
            (static_cast<int>(f->eager.size()) + p.index + 1) * 2 * kInstrSize;
        break;
      case Patch::kConstant:
        value = constants[p.index];
        break;
    }
    wasm::LEBHelper::write_padded_i32v(f->module.begin() + p.position,
                                       static_cast<int32_t>(value));
  }
  Address slot =
      wasm_chunk::LoadForIsolate(isolate, base::VectorOf(f->module), 1);
  if (slot == kNullAddress) return {};
  *reinterpret_cast<uint32_t*>(start) = static_cast<uint32_t>(slot);
  wasm_chunk::UnloadWithCode(isolate, code, slot, 1, f->module.size());
  return code;
}

wasm::WasmCompilationResult FinishWasmModuleFunction(
    OptimizedCompilationInfo* info) {
  std::unique_ptr<WasmFunction> f(
      static_cast<WasmFunction*>(info->wasm().function.release()));
  if (!f) FATAL("can't compile %s", info->GetDebugName().get());

  // Table slot, padding, a word for the pc of each call, and then what
  // wasm::LoadWasmCode needs.
  Zone zone(wasm::GetWasmEngine()->allocator(), ZONE_NAME);
  wasm::ZoneBuffer code(&zone, f->module.size() + 1024);
  int calls = std::max(f->calls, 1);
  code.write_u32(0);
  code.write_u32((2 + calls + 1) * kPcSize);  // Where the record is.
  for (int i = 0; i < calls + 1; ++i) code.write_u32(0);
  code.write_u32(static_cast<uint32_t>(f->patches.size()));
  code.write_u32(static_cast<uint32_t>(f->module.size()));
  for (const Patch& p : f->patches) {
    using K = wasm::WasmCodePatch;
    K kind = p.kind == Patch::kCall       ? K::kPc
             : p.kind == Patch::kEntry    ? K::kEntry
             : p.kind == Patch::kType     ? K::kType
             : p.kind == Patch::kFunction ? K::kFunction
                                          : K::kPointer;
    CHECK(kind != K::kPointer || p.kind == Patch::kPointer);
    code.write_u32(static_cast<uint32_t>(kind));
    code.write_u32(static_cast<uint32_t>(p.position));
    code.write_u32(p.kind == Patch::kCall ? kCallPcs + kPcSize * (p.index + 1)
                                          : p.index);
  }
  code.write(f->module.begin(), f->module.size());
  while (code.size() % kPcSize) code.write_u8(0);

  // The position of a call is looked up just before its pc.
  SourcePositionTableBuilder positions(
      &zone, SourcePositionTableBuilder::RECORD_SOURCE_POSITIONS);
  for (size_t i = 0; i < f->positions.size(); ++i) {
    if (!f->positions[i].IsKnown()) continue;
    positions.AddPosition(kCallPcs + kPcSize * static_cast<int>(i),
                          f->positions[i], false);
  }

  int size = static_cast<int>(code.size());
  wasm::WasmCompilationResult result;
  result.instr_buffer = NewAssemblerBuffer(size);
  memcpy(result.instr_buffer->start(), code.begin(), size);
  CodeDesc& desc = result.code_desc;
  desc.buffer = result.instr_buffer->start();
  desc.buffer_size = result.instr_buffer->size();
  desc.instr_size = size;
  desc.safepoint_table_offset = desc.handler_table_offset =
      desc.constant_pool_offset = desc.code_comments_offset =
          desc.jump_table_info_offset = size;
  desc.reloc_offset = desc.buffer_size;
  result.frame_slot_count = f->stack_slots;
  result.source_positions = positions.ToSourcePositionTableVector();
  result.result_tier = wasm::ExecutionTier::kTurbofan;
  if (info->code_kind() == CodeKind::WASM_TO_JS_FUNCTION) {
    result.kind = wasm::WasmCompilationResult::kWasmToJsWrapper;
  }
  return result;
}

}  // namespace v8::internal::compiler::turboshaft

#endif  // V8_HOST_ARCH_WASM32
