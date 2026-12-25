// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Writes the graph of an optimized function as a WebAssembly module. It follows
// the conventions of the builtins that cpp-emitter.cc writes: see
// src/builtins/cpp/README.md.

#include "src/compiler/turboshaft/wasm-writer.h"

#include <algorithm>
#include <functional>
#include <map>
#include <memory>
#include <queue>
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

// From src/builtins/cpp/prelude.h. mksnapshot doesn't have these.
#define WEAK __attribute__((weak))
extern WEAK __thread uint32_t v8_fp;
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
#define FOR_EACH_LIBM(V)                                                   \
  V(Log) V(Log2) V(Log10) V(Log1p) V(Expm1) V(Exp) V(Sin) V(Cos) V(Tan)    \
  V(Asin) V(Acos) V(Atan) V(Sinh) V(Cosh) V(Tanh) V(Asinh) V(Acosh)        \
  V(Atanh) V(Cbrt)
#define V(name) WEAK double v8_f64_##name(double x);
FOR_EACH_LIBM(V)
#undef V
#undef WEAK

namespace v8::internal::compiler::turboshaft {

namespace {

using namespace wasm_chunk;  // NOLINT(build/namespaces)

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
  enum Kind { kCall, kEager, kLazy, kConstant } kind;
  size_t position;
  int index;
};

struct WasmFunction : OptimizedCompilationInfo::WasmFunctionBase {
  explicit WasmFunction(Zone* zone) : translations(zone) {}
  Bytes module;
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
};

bool IsPlainC(const CallDescriptor* d) {
  return d->IsCFunctionCall() && (d->flags() & CallDescriptor::kNoAllocate);
}
bool IsStackInput(const CallDescriptor* d, size_t input) {
  return d->GetInputLocation(input).IsCallerFrameSlot() && !IsPlainC(d);
}
int StackSlot(const CallDescriptor* d, size_t input) {
  return -d->GetInputLocation(input).AsCallerFrameSlot() - 1;
}
int StackParameterCount(const CallDescriptor* d) {
  int count = 0;
  for (size_t i = 1; i < d->InputCount(); ++i) {
    if (IsStackInput(d, i)) count = std::max(count, StackSlot(d, i) + 1);
  }
  return count;
}

uint8_t TypeOf(MachineRepresentation rep) {
  switch (rep) {
    case MachineRepresentation::kWord64:
      return kI64;
    case MachineRepresentation::kFloat32:
      return kF32;
    case MachineRepresentation::kFloat64:
      return kF64;
    default:
      return kI32;
  }
}
uint8_t TypeOf(RegisterRepresentation rep) {
  switch (rep.value()) {
    case RegisterRepresentation::Enum::kWord64:
      return kI64;
    case RegisterRepresentation::Enum::kFloat32:
      return kF32;
    case RegisterRepresentation::Enum::kFloat64:
      return kF64;
    default:
      return kI32;
  }
}

class WasmWriter {
 public:
  WasmWriter(PipelineData* data, const CallDescriptor* descriptor)
      : info_(data->info()),
        isolate_(data->isolate()),
        graph_(data->graph()),
        descriptor_(descriptor),
        function_(new WasmFunction(data->info()->zone())) {}

  std::unique_ptr<WasmFunction> Write() {
    DefineFunctionLiterals();
    CollectVariables();
    if (!failed_) FindFolds();
    if (!failed_) ComputeLiveness();
    if (!failed_) AssignLocals();
    if (!failed_) LayOutFrame();
    if (!failed_) {
      EmitPrologue();
      EmitTree(graph_.StartBlock());
      Op(0x00);  // unreachable
    }
    if (failed_) {
      if (v8_flags.trace_opt || v8_flags.trace_deopt) {
        PrintF("[wasm-writer: giving up on %s: %s]\n",
               info_->GetDebugName().get(), why_.c_str());
      }
      return nullptr;
    }
    BuildModule();
    return std::move(function_);
  }

 private:
  struct Variable {
    RegisterRepresentation rep;
    uint32_t local;  // Several variables can have the same one.
    int tagged;  // The index among the tagged ones, or -1.
  };
  static constexpr uint32_t kNoLocal = ~0u;
  using Set = std::vector<uint64_t>;

  void Fail(const std::string& why) {
    if (!failed_) why_ = why;
    failed_ = true;
  }

  // --- Bytes -----------------------------------------------------------------

  void Op(uint8_t op) { code_.push_back(op); }
  void U32(uint32_t value) { AppendU32(&code_, value); }
  void I32Const(int32_t value) {
    Op(0x41);
    AppendI64(&code_, value);
  }
  void I64Const(int64_t value) {
    Op(0x42);
    AppendI64(&code_, value);
  }
  void F64Const(uint64_t bits) {
    Op(0x44);
    for (int i = 0; i < 8; ++i) Op(bits >> (8 * i));
  }
  void F32Const(uint32_t bits) {
    Op(0x43);
    for (int i = 0; i < 4; ++i) Op(bits >> (8 * i));
  }
  void PatchedConst(Patch::Kind kind, int index) {
    Op(0x41);
    function_->patches.push_back({kind, code_.size(), index});
    for (int i = 0; i < 5; ++i) Op(0);
  }
  void Get(uint32_t local) {
    Op(0x20);
    U32(local);
  }
  void SetLocal(uint32_t local) {
    Op(0x21);
    U32(local);
  }
  void Tee(uint32_t local) {
    Op(0x22);
    U32(local);
  }
  void Memory(uint8_t op, int align, uint32_t offset) {
    Op(op);
    U32(align);
    U32(offset);
  }
  void Load32(uint32_t offset) { Memory(0x28, 2, offset); }
  void Store32(uint32_t offset) { Memory(0x36, 2, offset); }

  uint32_t NewLocal(uint8_t type) {
    locals_.push_back(type);
    return kParameters + static_cast<uint32_t>(locals_.size()) - 1;
  }
  uint32_t AcquireTemp(uint8_t type) {
    std::vector<uint32_t>& free = free_temps_[type];
    if (free.empty()) return NewLocal(type);
    uint32_t local = free.back();
    free.pop_back();
    return local;
  }
  void ReleaseTemp(uint8_t type, uint32_t local) {
    free_temps_[type].push_back(local);
  }

  uint32_t TypeIndex(const Bytes& type) {
    auto [it, inserted] =
        types_.insert({type, static_cast<uint32_t>(types_.size())});
    if (inserted) type_order_.push_back(type);
    return it->second;
  }
  void CallSlot(uint32_t slot, const Bytes& type) {
    I32Const(slot);
    CallIndirect(type);
  }
  void CallIndirect(const Bytes& type) {
    Op(0x11);
    U32(TypeIndex(type));
    U32(0);
  }

  // --- Values ----------------------------------------------------------------

  base::Vector<const RegisterRepresentation> Outputs(const Operation& op) {
    if (const CallOp* call = op.TryCast<CallOp>()) return call->results_rep();
    if (op.Is<MakeTupleOp>() || op.Is<ProjectionOp>() || op.Is<DidntThrowOp>() ||
        op.Is<ConstantOp>()) {
      return {};
    }
    return op.outputs_rep();
  }

  void CollectVariables() {
    uint32_t ids = graph_.op_id_count();
    first_variable_.assign(ids, -1);
    uses_.assign(ids, 0);
    folded_.assign(ids, false);
    if (ids > 60000) return Fail("too big");
    for (const Block& block : graph_.blocks()) {
      for (const Operation& op : graph_.operations(block)) {
        auto reps = Outputs(op);
        for (size_t i = 0; i < reps.size(); ++i) {
          int tagged =
              reps[i] == RegisterRepresentation::Tagged() ? tagged_count_++ : -1;
          if (i == 0) {
            first_variable_[graph_.Index(op).id()] =
                static_cast<int>(variables_.size());
          }
          if (reps[i] != RegisterRepresentation::Tagged() &&
              reps[i] != RegisterRepresentation::Word32() &&
              reps[i] != RegisterRepresentation::Word64() &&
              reps[i] != RegisterRepresentation::Float32() &&
              reps[i] != RegisterRepresentation::Float64()) {
            return Fail(std::string("representation of ") + op.ToString());
          }
          variables_.push_back({reps[i], kNoLocal, tagged});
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

  // --- Folding -----------------------------------------------------------------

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
        return true;
      case Opcode::kLoad:
        return !op.Cast<LoadOp>().kind.is_atomic;
      default:
        return false;
    }
  }
  static bool Writes(const Operation& op) {
    return op.Is<StoreOp>() || op.Is<CallOp>() || op.Is<AtomicRMWOp>() ||
           op.Is<AtomicWord32PairOp>() || op.Is<MemoryBarrierOp>();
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
    std::vector<int> position(graph_.op_id_count(), -1);
    std::vector<int> block_of(graph_.op_id_count(), -1);
    for (const Block& block : graph_.blocks()) {
      std::vector<const Operation*> ops;
      std::vector<int> writes, calls;
      int w = 0, c = 0;
      for (const Operation& op : graph_.operations(block)) {
        block_of[graph_.Index(op).id()] = block.index().id();
        ops.push_back(&op);
        writes.push_back(w += Writes(op));
        calls.push_back(c += op.Is<CallOp>());
      }
      for (int i = static_cast<int>(ops.size()) - 1; i >= 0; --i) {
        uint32_t id = graph_.Index(*ops[i]).id();
        position[id] = i;
        if (uses_[id] != 1 || !IsPure(*ops[i])) continue;
        if (block_of[user[id]] != static_cast<int>(block.index().id())) {
          continue;
        }
        int at = position[user[id]];
        // What the user itself does comes after it reads its inputs.
        if (at <= i || calls[at - 1] != calls[i]) continue;
        if (ops[i]->Is<LoadOp>() && writes[at - 1] != writes[i]) continue;
        folded_[id] = true;
        position[id] = at;
      }
    }
  }

  bool IsUnused(const Operation& op) const {
    return (IsPure(op) || op.Is<PhiOp>() || op.Is<ParameterOp>()) &&
           uses_[graph_.Index(op).id()] == 0;
  }

  // --- Liveness ----------------------------------------------------------------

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
  // Only of tagged variables, which have to be in the frame during calls.
  void Use(OpIndex input, Set* live) const {
    ForEachVariable(input, [&](int v) {
      if (variables_[v].tagged >= 0) Add(live, variables_[v].tagged);
    });
  }
  static void Add(Set* set, int i) { (*set)[i / 64] |= uint64_t{1} << (i % 64); }
  static bool Has(const Set& set, int i) {
    return set[i / 64] >> (i % 64) & 1;
  }

  void Transfer(const Operation& op, Set* live) const {
    uint32_t id = graph_.Index(op).id();
    if (folded_[id] || op.Is<PhiOp>() || op.Is<FrameStateOp>() ||
        IsAlias(op) || op.Is<CheckExceptionOp>() || IsUnused(op)) {
      if (op.Is<PhiOp>()) Kill(op, live);
      return;
    }
    Kill(op, live);
    for (OpIndex i : op.inputs()) Use(i, live);
  }
  void Kill(const Operation& op, Set* live) const {
    int first = first_variable_[graph_.Index(op).id()];
    if (first < 0) return;
    int count = op.Is<CallOp>()
                    ? static_cast<int>(op.Cast<CallOp>().results_rep().size())
                    : static_cast<int>(op.outputs_rep().size());
    for (int i = first; i < first + count; ++i) {
      int t = variables_[i].tagged;
      if (t >= 0) (*live)[t / 64] &= ~(uint64_t{1} << (t % 64));
    }
  }

  Set LiveOut(const Block& block) const {
    Set live(tagged_count_ / 64 + 1);
    for (const Block* s : SuccessorBlocks(block, graph_)) {
      const Set& in = live_in_[s->index().id()];
      for (size_t i = 0; i < in.size(); ++i) live[i] |= in[i];
      int predecessor = s->GetPredecessorIndex(&block);
      for (const Operation& op : graph_.operations(*s)) {
        if (const PhiOp* phi = op.TryCast<PhiOp>()) {
          if (!IsUnused(op)) Use(phi->input(predecessor), &live);
        }
      }
    }
    return live;
  }

  void ComputeLiveness() {
    live_in_.assign(graph_.block_count(), Set(tagged_count_ / 64 + 1));
    std::vector<int> tagged_variable;
    for (size_t i = 0; i < variables_.size(); ++i) {
      if (variables_[i].tagged >= 0) {
        tagged_variable.push_back(static_cast<int>(i));
      }
    }
    for (bool changed = true, last = false; changed || !last;) {
      last = !changed;
      changed = false;
      for (int b = static_cast<int>(graph_.block_count()) - 1; b >= 0; --b) {
        const Block& block = graph_.Get(BlockIndex(b));
        Set live = LiveOut(block);
        std::vector<const Operation*> ops;
        for (const Operation& op : graph_.operations(block)) ops.push_back(&op);
        for (size_t i = ops.size(); i-- > 0;) {
          // Once nothing changes any more, note what each call has to spill.
          if (last && ops[i]->Is<CallOp>()) {
            const CallOp& call = ops[i]->Cast<CallOp>();
            Set after = live;
            Kill(call, &after);
            std::vector<int>& reload = reloads_[ops[i]];
            for (int t = 0; t < tagged_count_; ++t) {
              if (Has(after, t)) reload.push_back(tagged_variable[t]);
            }
            Set state(live.size());
            if (call.HasFrameState()) {
              Use(call.frame_state().value(), &state);
            }
            std::vector<int>& extra = spill_only_[ops[i]];
            for (int t = 0; t < tagged_count_; ++t) {
              if (Has(state, t) && !Has(after, t)) {
                extra.push_back(tagged_variable[t]);
              }
            }
          }
          Transfer(*ops[i], &live);
        }
        if (live != live_in_[b]) {
          live_in_[b] = std::move(live);
          changed = true;
        }
      }
    }
  }

  // --- Locals ------------------------------------------------------------------

  // Engines take time and memory for every local at every merge, so variables
  // that aren't live at the same time share them, as in a linear scan register
  // allocator. A range goes from the definition to the last use in the order of
  // the blocks, or to the end of the last loop around that use that doesn't
  // contain the definition: every block of a loop is between its header and its
  // back edge.
  void AssignLocals() {
    struct Range {
      int start, end = -1;
      int hint = -1;  // A variable whose local would save a copy.
    };
    std::vector<Range> ranges(variables_.size());
    std::vector<int> block_end(graph_.block_count());
    std::vector<std::pair<int, int>> loops;
    int position = 0;
    for (const Block& block : graph_.blocks()) {
      position += 2 * block.OpCountUpperBound() + 2;
      block_end[block.index().id()] = position;
    }
    auto use = [&](OpIndex input, int at) {
      ForEachVariable(input, [&](int v) {
        ranges[v].end = std::max(ranges[v].end, at);
      });
    };
    position = 0;
    for (const Block& block : graph_.blocks()) {
      const int start = position;
      const int end = block_end[block.index().id()];
      if (block.IsLoop()) {
        int back = block_end[block.LastPredecessor()->index().id()];
        if (back >= end) loops.push_back({start, back});
      }
      for (const Operation& op : graph_.operations(block)) {
        position += 2;
        uint32_t id = graph_.Index(op).id();
        if (folded_[id] || op.Is<FrameStateOp>() || IsAlias(op) ||
            op.Is<CheckExceptionOp>() || IsUnused(op)) {
          continue;
        }
        int defined = position;
        if (const PhiOp* phi = op.TryCast<PhiOp>()) {
          // Phis are set together at the end of each predecessor.
          defined = start;
          int v = first_variable_[id];
          int i = 0;
          for (const Block* predecessor : block.Predecessors()) {
            OpIndex input = phi->input(i++);
            use(input, block_end[predecessor->index().id()]);
            int from = VariableOf(input);
            if (from < 0) continue;
            if (IsBackedge(*predecessor, block)) {
              ranges[from].hint = v;
            } else {
              ranges[v].hint = from;
            }
          }
        } else {
          // Only these read all their inputs before they set their output.
          if (IsPure(op)) ++defined;
          if (op.Is<OsrValueOp>()) defined = 0;
          for (OpIndex input : op.inputs()) use(input, position);
        }
        if (first_variable_[id] < 0) continue;
        size_t outputs = Outputs(op).size();
        for (size_t i = 0; i < outputs; ++i) {
          Range& range = ranges[first_variable_[id] + i];
          range.start = defined;
          range.end = std::max(range.end, defined);
        }
      }
      position = end;
    }

    std::vector<int> order;
    for (size_t v = 0; v < ranges.size(); ++v) {
      Range& range = ranges[v];
      if (range.end < 0) continue;  // Folded or unused.
      order.push_back(static_cast<int>(v));
      auto loop = std::upper_bound(loops.begin(), loops.end(),
                                   std::pair<int, int>{range.start, kMaxInt});
      for (; loop != loops.end() && loop->first <= range.end; ++loop) {
        range.end = std::max(range.end, loop->second);
      }
    }
    std::stable_sort(order.begin(), order.end(), [&](int a, int b) {
      return ranges[a].start < ranges[b].start;
    });
    using Active = std::pair<int, int>;  // The end and the variable.
    std::priority_queue<Active, std::vector<Active>, std::greater<Active>>
        active;
    std::map<uint8_t, std::vector<uint32_t>> free;
    for (int v : order) {
      while (!active.empty() && active.top().first < ranges[v].start) {
        const Variable& done = variables_[active.top().second];
        free[TypeOf(done.rep)].push_back(done.local);
        active.pop();
      }
      uint8_t type = TypeOf(variables_[v].rep);
      std::vector<uint32_t>& locals = free[type];
      if (locals.empty()) {
        variables_[v].local = NewLocal(type);
      } else {
        auto local = locals.end() - 1;
        if (ranges[v].hint >= 0) {
          auto hinted = std::find(locals.begin(), locals.end(),
                                  variables_[ranges[v].hint].local);
          if (hinted != locals.end()) local = hinted;
        }
        variables_[v].local = *local;
        locals.erase(local);
      }
      active.push({ranges[v].end, v});
    }
  }

  // --- The frame -----------------------------------------------------------------

  // From the entry stack pointer down: return address, fp (which v8_fp points
  // to), context, function, argument count, size of the raw part, raw part,
  // spilled tagged values and outgoing arguments. Addresses are relative to the
  // lowest one, since loads and stores can't have negative offsets.
  int FromFp(int offset) const { return frame_size_ - 8 + offset; }
  int RawSlot(int i) const {
    return FromFp(-16) - stack_slot_bytes_ - 8 * (i + 1);
  }
  int SpillSlot(int i) const { return FromFp(-16) - raw_size_ - 4 * (i + 1); }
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
      if (!eager && variables_[v].tagged >= 0) return;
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
          catches_ |= call->descriptor->lazy_deopt_on_throw ==
                      LazyDeoptOnThrow::kYes;
          if (!IsPlainC(call->descriptor->descriptor)) {
            outgoing = std::max<int>(
                outgoing,
                reloads_[&op].size() + spill_only_[&op].size() +
                    StackParameterCount(call->descriptor->descriptor));
          }
          if (call->HasFrameState()) {
            raw_values = std::max<int>(
                raw_values,
                RawValues(call->frame_state().value(), false).size());
          }
        } else if (const DeoptimizeIfOp* d = op.TryCast<DeoptimizeIfOp>()) {
          raw_values = std::max<int>(
              raw_values, RawValues(d->frame_state(), true).size());
        } else if (const DeoptimizeOp* d = op.TryCast<DeoptimizeOp>()) {
          raw_values = std::max<int>(
              raw_values, RawValues(d->frame_state(), true).size());
        } else if (const StackSlotOp* s = op.TryCast<StackSlotOp>()) {
          if (s->is_tagged) return Fail("tagged stack slot");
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
    frame_size_ = 24 + raw_size_ + 4 * outgoing;
    function_->stack_slots = frame_size_ / 4;
    function_->parameters =
        static_cast<int>(descriptor_->ParameterSlotCount());
  }

  void EmitPrologue() {
    low_ = NewLocal(kI32);
    parent_fp_ = NewLocal(kI32);
    exception_ = NewLocal(kI32);
    if (catches_) {
      native_sp_ = NewLocal(kI32);
      CallSlot(FunctionSlot(v8_get_native_sp), MakeType({}, {kI32}));
      SetLocal(native_sp_);
    }
    if (info_->is_osr()) return EmitOsrPrologue();
    I32Const(0);
    Load32(info_->wasm().sp_address);
    I32Const(frame_size_);
    Op(0x6b);
    SetLocal(low_);
    I32Const(0);
    Load32(info_->wasm().fp_address);
    SetLocal(parent_fp_);
    auto store = [&](int offset, uint32_t local) {
      Get(low_);
      Get(local);
      Store32(FromFp(offset));
    };
    store(0, parent_fp_);
    store(-4, 3);  // context
    store(-8, 0);  // function
    store(-12, 2);  // argc
    StoreRawSize(false);
    SetFp();
  }
  // On-stack replacement takes over the frame that the interpreter built. Its
  // registers are below the part that both kinds of frames have.
  void EmitOsrPrologue() {
    I32Const(0);
    Load32(info_->wasm().fp_address);
    I32Const(FromFp(0));
    Op(0x6b);
    SetLocal(low_);
    Get(low_);
    Load32(FromFp(0));
    SetLocal(parent_fp_);
    int parameters = static_cast<int>(descriptor_->JSParameterCount());
    for (const Block& block : graph_.blocks()) {
      for (const Operation& op : graph_.operations(block)) {
        const OsrValueOp* value = op.TryCast<OsrValueOp>();
        if (!value || uses_[graph_.Index(op).id()] == 0) continue;
        Get(low_);
        if (value->index == Linkage::kOsrContextSpillSlotIndex) {
          Load32(FromFp(-4));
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
    Get(low_);
    I32Const(raw_size_ | (handler ? kCppFrameHasHandler : 0));
    Store32(FromFp(-16));
  }
  void SetFp() {
    I32Const(0);
    Get(low_);
    I32Const(FromFp(0));
    Op(0x6a);
    Store32(info_->wasm().fp_address);
  }
  void Leave() {
    I32Const(0);
    Get(low_);
    I32Const(frame_size_);
    Op(0x6a);
    Store32(info_->wasm().sp_address);
    I32Const(0);
    Get(parent_fp_);
    Store32(info_->wasm().fp_address);
  }

  // --- Control flow --------------------------------------------------------------

  struct Label {
    enum Kind { kOther, kBlock, kLoop } kind;
    uint32_t block;
  };
  void Open(uint8_t op, Label label = {Label::kOther, 0}) {
    Op(op);
    Op(kVoid);
    labels_.push_back(label);
  }
  void Else() { Op(0x05); }
  void Close() {
    Op(0x0b);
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

  void EmitTree(const Block& block) {
    if (failed_) return;
    if (++depth_ > 1500) return Fail("nesting");
    if (block.IsLoop()) Open(0x03, {Label::kLoop, block.index().id()});
    std::vector<const Block*> merges;
    for (const Block* child : block.Children()) {
      if (IsMerge(*child)) merges.push_back(child);
    }
    std::sort(merges.begin(), merges.end(), [](const Block* a, const Block* b) {
      return a->index() > b->index();
    });
    for (const Block* m : merges) Open(0x02, {Label::kBlock, m->index().id()});
    EmitBlock(block);
    for (size_t i = merges.size(); i-- > 0;) {
      Close();
      EmitTree(*merges[i]);
    }
    if (block.IsLoop()) Close();
    --depth_;
  }

  void Branch(const Block& from, const Block& to) {
    int predecessor = to.GetPredecessorIndex(&from);
    std::vector<uint32_t> targets;
    for (const Operation& op : graph_.operations(to)) {
      const PhiOp* phi = op.TryCast<PhiOp>();
      if (!phi || IsUnused(op)) continue;
      int v = VariableOf(graph_.Index(op));
      if (VariableOf(phi->input(predecessor)) == v) continue;
      Push(phi->input(predecessor));
      targets.push_back(variables_[v].local);
    }
    for (size_t i = targets.size(); i-- > 0;) SetLocal(targets[i]);
    bool backedge = IsBackedge(from, to);
    if (!backedge && !IsMerge(to)) return EmitTree(to);
    Label::Kind kind = backedge ? Label::kLoop : Label::kBlock;
    for (size_t i = labels_.size(); i-- > 0;) {
      if (labels_[i].kind == kind && labels_[i].block == to.index().id()) {
        Op(0x0c);
        U32(static_cast<uint32_t>(labels_.size() - 1 - i));
        return;
      }
    }
    Fail("irreducible control flow");
  }

  void EmitBlock(const Block& block) {
    std::vector<const Operation*> ops;
    for (const Operation& op : graph_.operations(block)) ops.push_back(&op);
    for (size_t i = 0; i < ops.size() && !failed_; ++i) {
      EmitStatement(block, *ops[i], i + 1 < ops.size() ? ops[i + 1] : nullptr);
    }
  }

  // --- Constants -------------------------------------------------------------------

  void PushObject(IndirectHandle<HeapObject> object) {
    if (HeapLayout::InReadOnlySpace(*object)) {
      return I32Const(static_cast<int32_t>((*object).ptr()));
    }
    std::vector<WasmFunction::Constant>& constants = function_->constants;
    size_t i = 0;
    while (i < constants.size() && (constants[i].object.is_null() ||
                                    *constants[i].object != *object)) {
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
        return I32Const(op.word32());
      case ConstantOp::Kind::kWord64:
        return I64Const(op.word64());
      case ConstantOp::Kind::kFloat32:
        return F32Const(op.float32().get_bits());
      case ConstantOp::Kind::kFloat64:
        return F64Const(op.float64().get_bits());
      case ConstantOp::Kind::kSmi:
        return I32Const(static_cast<int32_t>(op.smi().ptr()));
      case ConstantOp::Kind::kTaggedIndex:
        return I32Const(static_cast<int32_t>(
            TaggedIndex::FromIntptr(op.tagged_index()).ptr()));
      case ConstantOp::Kind::kExternal:
        return I32Const(
            static_cast<int32_t>(AddressOf(op.external_reference())));
      case ConstantOp::Kind::kNumber: {
        double value = op.number().get_scalar();
        int32_t smi;
        if (DoubleToSmiInteger(value, &smi)) {
          return I32Const(static_cast<int32_t>(Smi::FromInt(smi).ptr()));
        }
        function_->constants.push_back({{}, value});
        return LoadConstant(function_->constants.size() - 1);
      }
      case ConstantOp::Kind::kHeapObject:
      case ConstantOp::Kind::kTrustedHeapObject:
        return PushObject(op.handle());
      default:
        return Fail("constant " + op.ToString());
    }
  }

  uint32_t AddressOf(ExternalReference reference) {
    return static_cast<uint32_t>(
        reference.IsIsolateFieldId()
            ? isolate_->isolate_root() + reference.offset_from_root_register()
            : reference.address());
  }

  // --- Expressions -------------------------------------------------------------------

  void Push(OpIndex input) {
    auto [index, output] = Resolve(input);
    const Operation& op = graph_.Get(index);
    if (const ConstantOp* constant = op.TryCast<ConstantOp>()) {
      return PushConstant(*constant);
    }
    if (op.Is<LoadRootRegisterOp>()) {
      return I32Const(static_cast<int32_t>(isolate_->isolate_root()));
    }
    if (folded_[index.id()]) return PushOperation(op);
    int v = first_variable_[index.id()];
    if (v < 0) return Fail("value of " + op.ToString());
    Get(variables_[v + output].local);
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
    if (folded) {
      I32Const(0);
      return offset + (constant->kind == ConstantOp::Kind::kExternal
                           ? AddressOf(constant->external_reference())
                           : constant->word32());
    }
    if (!index.valid() && graph_.Get(base).Is<LoadRootRegisterOp>()) {
      I32Const(0);
      return static_cast<uint32_t>(isolate_->isolate_root()) + offset;
    }
    Push(base);
    if (index.valid()) {
      Push(index.value());
      if (scale) {
        I32Const(scale);
        Op(0x74);
      }
      Op(0x6a);
    }
    if (offset < 0) {
      I32Const(offset);
      Op(0x6a);
      return 0;
    }
    return offset;
  }

  void EmitLoad(MemoryRepresentation rep, uint32_t offset) {
    switch (rep.value()) {
      case MemoryRepresentation::Enum::kInt8:
        return Memory(0x2c, 0, offset);
      case MemoryRepresentation::Enum::kUint8:
        return Memory(0x2d, 0, offset);
      case MemoryRepresentation::Enum::kInt16:
        return Memory(0x2e, 1, offset);
      case MemoryRepresentation::Enum::kUint16:
        return Memory(0x2f, 1, offset);
      case MemoryRepresentation::Enum::kInt64:
      case MemoryRepresentation::Enum::kUint64:
        return Memory(0x29, 3, offset);
      case MemoryRepresentation::Enum::kFloat32:
        return Memory(0x2a, 2, offset);
      case MemoryRepresentation::Enum::kFloat64:
        return Memory(0x2b, 3, offset);
      case MemoryRepresentation::Enum::kFloat16:
      case MemoryRepresentation::Enum::kSimd128:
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
        return Memory(0x3a, 0, offset);
      case MemoryRepresentation::Enum::kInt16:
      case MemoryRepresentation::Enum::kUint16:
        return Memory(0x3b, 1, offset);
      case MemoryRepresentation::Enum::kInt64:
      case MemoryRepresentation::Enum::kUint64:
        return Memory(0x37, 3, offset);
      case MemoryRepresentation::Enum::kFloat32:
        return Memory(0x38, 2, offset);
      case MemoryRepresentation::Enum::kFloat64:
        return Memory(0x39, 3, offset);
      case MemoryRepresentation::Enum::kFloat16:
      case MemoryRepresentation::Enum::kSimd128:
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
  Operands PushBoth(const Operation& op, uint8_t type) {
    Push(op.input(0));
    Operands t;
    t.a = AcquireTemp(type);
    SetLocal(t.a);
    Push(op.input(1));
    t.b = AcquireTemp(type);
    SetLocal(t.b);
    return t;
  }
  void Release(Operands t, uint8_t type) {
    ReleaseTemp(type, t.a);
    ReleaseTemp(type, t.b);
  }

  void PushDivision(const WordBinopOp& b) {
    using K = WordBinopOp::Kind;
    bool is_signed = b.kind == K::kSignedDiv || b.kind == K::kSignedMod;
    bool mod = b.kind == K::kSignedMod || b.kind == K::kUnsignedMod;
    uint8_t op = b.kind == K::kSignedDiv     ? 0x6d
                 : b.kind == K::kUnsignedDiv ? 0x6e
                 : b.kind == K::kSignedMod   ? 0x6f
                                             : 0x70;
    const ConstantOp* divisor = AsConstant(b.right());
    if (divisor && divisor->kind == ConstantOp::Kind::kWord32 &&
        divisor->word32() != 0 && divisor->word32() != 0xffffffffu) {
      Push(b.left());
      Push(b.right());
      return Op(op);
    }
    // As on ARM, dividing by zero gives zero and nothing traps.
    Operands t = PushBoth(b, kI32);
    if (mod) {
      Get(t.a);
    } else {
      I32Const(0);
    }
    if (is_signed && !mod) {
      I32Const(0);
      Get(t.a);
      Op(0x6b);
      Get(t.a);
      Get(t.b);
      I32Const(1);
      Get(t.b);
      I32Const(1);
      Op(0x6a);
      I32Const(1);
      Op(0x4b);  // b is neither -1 nor 0
      Op(0x1b);
      Op(op);
      Get(t.b);
      I32Const(-1);
      Op(0x46);
      Op(0x1b);
    } else {
      Get(t.a);
      Get(t.b);
      I32Const(1);
      Get(t.b);
      Op(0x1b);
      Op(op);
    }
    Get(t.b);
    Op(0x45);
    Op(0x1b);
    Release(t, kI32);
  }

  static uint32_t Slot(const void* function) {
    return static_cast<uint32_t>(reinterpret_cast<uintptr_t>(function));
  }
  template <typename F>
  static uint32_t FunctionSlot(F* function) {
    return static_cast<uint32_t>(reinterpret_cast<uintptr_t>(function));
  }

  void PushOperation(const Operation& op) {
    auto binary = [&](uint8_t code) {
      Push(op.input(0));
      Push(op.input(1));
      Op(code);
    };
    auto unary = [&](uint8_t code) {
      Push(op.input(0));
      Op(code);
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
            case K::kAdd: return binary(0x7c);
            case K::kSub: return binary(0x7d);
            case K::kMul: return binary(0x7e);
            case K::kBitwiseAnd: return binary(0x83);
            case K::kBitwiseOr: return binary(0x84);
            case K::kBitwiseXor: return binary(0x85);
            default: return Fail(op.ToString());
          }
        }
        switch (b.kind) {
          case K::kAdd: return binary(0x6a);
          case K::kSub: return binary(0x6b);
          case K::kMul: return binary(0x6c);
          case K::kBitwiseAnd: return binary(0x71);
          case K::kBitwiseOr: return binary(0x72);
          case K::kBitwiseXor: return binary(0x73);
          case K::kSignedMulOverflownBits:
          case K::kUnsignedMulOverflownBits: {
            uint8_t extend = b.kind == K::kSignedMulOverflownBits ? 0xac : 0xad;
            Push(b.left());
            Op(extend);
            Push(b.right());
            Op(extend);
            Op(0x7e);
            I64Const(32);
            Op(0x88);
            return Op(0xa7);
          }
          default:
            return PushDivision(b);
        }
      }
      case Opcode::kShift: {
        const ShiftOp& s = op.Cast<ShiftOp>();
        if (s.rep != WordRepresentation::Word32()) return Fail(op.ToString());
        switch (s.kind) {
          case ShiftOp::Kind::kShiftRightArithmeticShiftOutZeros:
          case ShiftOp::Kind::kShiftRightArithmetic:
            return binary(0x75);
          case ShiftOp::Kind::kShiftRightLogical:
            return binary(0x76);
          case ShiftOp::Kind::kShiftLeft:
            return binary(0x74);
          case ShiftOp::Kind::kRotateRight:
            return binary(0x78);
          case ShiftOp::Kind::kRotateLeft:
            return binary(0x77);
        }
        UNREACHABLE();
      }
      case Opcode::kWordUnary: {
        const WordUnaryOp& u = op.Cast<WordUnaryOp>();
        if (u.rep != WordRepresentation::Word32()) return Fail(op.ToString());
        switch (u.kind) {
          case WordUnaryOp::Kind::kReverseBytes: {
            // (rotl(x, 8) & 0x00ff00ff) | (rotr(x, 8) & 0xff00ff00)
            Push(op.input(0));
            uint32_t t = AcquireTemp(kI32);
            Tee(t);
            I32Const(8);
            Op(0x77);
            I32Const(0x00ff00ff);
            Op(0x71);
            Get(t);
            I32Const(8);
            Op(0x78);
            I32Const(0xff00ff00);
            Op(0x71);
            ReleaseTemp(kI32, t);
            return Op(0x72);
          }
          case WordUnaryOp::Kind::kCountLeadingZeros: return unary(0x67);
          case WordUnaryOp::Kind::kCountTrailingZeros: return unary(0x68);
          case WordUnaryOp::Kind::kPopCount: return unary(0x69);
          case WordUnaryOp::Kind::kSignExtend8: return unary(0xc0);
          case WordUnaryOp::Kind::kSignExtend16: return unary(0xc1);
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
        static constexpr uint8_t kCodes[4][5] = {
            {0x61, 0x63, 0x65, 0, 0},
            {0x5b, 0x5d, 0x5f, 0, 0},
            {0x51, 0x53, 0x57, 0x54, 0x58},
            {0x46, 0x48, 0x4c, 0x49, 0x4d}};
        const ConstantOp* right = AsConstant(c.right());
        if (row == 3 && c.kind == ComparisonOp::Kind::kEqual && right &&
            right->kind == ConstantOp::Kind::kWord32 && right->word32() == 0) {
          return unary(0x45);
        }
        switch (c.kind) {
          case ComparisonOp::Kind::kEqual: return binary(kCodes[row][0]);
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
        int d = b.rep == FloatRepresentation::Float32() ? 0xa0 - 0x92 : 0;
        switch (b.kind) {
          case K::kAdd: return binary(0xa0 - d);
          case K::kSub: return binary(0xa1 - d);
          case K::kMul: return binary(0xa2 - d);
          case K::kDiv: return binary(0xa3 - d);
          case K::kMin: return binary(0xa4 - d);
          case K::kMax: return binary(0xa5 - d);
          default: break;
        }
        if (d) return Fail(op.ToString());
        Push(b.left());
        Push(b.right());
        return CallSlot(FunctionSlot(b.kind == K::kMod     ? v8_f64_mod
                                     : b.kind == K::kPower ? v8_f64_pow
                                                           : v8_f64_atan2),
                        MakeType({kF64, kF64}, {kF64}));
      }
      case Opcode::kFloatUnary: {
        const FloatUnaryOp& u = op.Cast<FloatUnaryOp>();
        using K = FloatUnaryOp::Kind;
        bool narrow = u.rep == FloatRepresentation::Float32();
        int d = narrow ? 0x99 - 0x8b : 0;
        switch (u.kind) {
          case K::kAbs: return unary(0x99 - d);
          case K::kNegate: return unary(0x9a - d);
          case K::kRoundUp: return unary(0x9b - d);
          case K::kRoundDown: return unary(0x9c - d);
          case K::kRoundToZero: return unary(0x9d - d);
          case K::kRoundTiesEven: return unary(0x9e - d);
          case K::kSqrt: return unary(0x9f - d);
          case K::kSilenceNaN: {
            uint8_t type = narrow ? kF32 : kF64;
            Push(op.input(0));
            uint32_t t = AcquireTemp(type);
            Tee(t);
            if (narrow) {
              F32Const(0x7fc00000);
            } else {
              F64Const(0x7ff8000000000000);
            }
            Get(t);
            Get(t);
            Op(narrow ? 0x5b : 0x61);
            ReleaseTemp(type, t);
            return Op(0x1b);
          }
          default:
            break;
        }
        if (narrow) return Fail(op.ToString());
        Push(op.input(0));
        uint32_t slot = 0;
        switch (u.kind) {
#define V(name)                             \
  case K::k##name:                          \
    slot = FunctionSlot(v8_f64_##name);     \
    break;
          FOR_EACH_LIBM(V)
#undef V
          default:
            return Fail(op.ToString());
        }
        return CallSlot(slot, MakeType({kF64}, {kF64}));
      }
      case Opcode::kChange:
        return PushChange(op.Cast<ChangeOp>());
      case Opcode::kBitcastWord32PairToFloat64:
        PushPair(op.input(1), op.input(0));
        return Op(0xbf);
      case Opcode::kSelect: {
        Push(op.input(1));
        Push(op.input(2));
        Push(op.input(0));
        return Op(0x1b);
      }
      case Opcode::kLoad: {
        const LoadOp& l = op.Cast<LoadOp>();
        return EmitLoad(l.loaded_rep,
                        PushAddress(l.base(), l.index(), l.element_size_log2,
                                    l.offset, l.kind.tagged_base));
      }
      default:
        return Fail(op.ToString());
    }
  }

  void PushPair(OpIndex low, OpIndex high) {
    Push(low);
    Op(0xad);
    Push(high);
    Op(0xad);
    I64Const(32);
    Op(0x86);
    Op(0x84);
  }

  void Saturate(bool from_f64, bool is_signed, bool wide) {
    Op(0xfc);
    U32((wide ? 4 : 0) + (from_f64 ? 2 : 0) + (is_signed ? 0 : 1));
  }

  void PushChange(const ChangeOp& c) {
    using K = ChangeOp::Kind;
    using R = RegisterRepresentation;
    bool from64 = c.from == R::Float64(), to64 = c.to == R::Float64();
    Push(c.input());
    switch (c.kind) {
      case K::kFloatConversion:
        if (c.from == c.to) return;
        return Op(from64 ? 0xb6 : 0xbb);
      case K::kSignedToFloat:
        if (c.from != R::Word32()) break;
        return Op(to64 ? 0xb7 : 0xb2);
      case K::kUnsignedToFloat:
        if (c.from != R::Word32()) break;
        return Op(to64 ? 0xb8 : 0xb3);
      case K::kZeroExtend:
        return Op(0xad);
      case K::kSignExtend:
        return Op(0xac);
      case K::kTruncate:
        return Op(0xa7);
      case K::kExtractLowHalf:
        Op(0xbd);
        return Op(0xa7);
      case K::kExtractHighHalf:
        Op(0xbd);
        I64Const(32);
        Op(0x88);
        return Op(0xa7);
      case K::kSignedFloatTruncateOverflowToMin:
        if (c.to != R::Word32()) break;
        return Saturate(from64, true, false);
      case K::kUnsignedFloatTruncateOverflowToMin:
        if (c.to != R::Word32()) break;
        return Saturate(from64, false, false);
      case K::kJSFloatTruncate: {
        // The low half of a wider conversion, unless even that is too narrow.
        uint32_t x = AcquireTemp(kF64), t = AcquireTemp(kI64);
        Tee(x);
        Saturate(true, true, true);
        Tee(t);
        I64Const(std::numeric_limits<int64_t>::max());
        Op(0x7d);
        I64Const(2);
        Op(0x54);
        Op(0x04);
        Op(kI32);
        Get(x);
        CallSlot(FunctionSlot(v8_js_truncate_slow), MakeType({kF64}, {kI32}));
        Else();
        Get(t);
        Op(0xa7);
        Op(0x0b);
        ReleaseTemp(kF64, x);
        ReleaseTemp(kI64, t);
        return;
      }
      case K::kBitcast:
        if (c.from == R::Float32()) return Op(0xbc);
        if (c.to == R::Float32()) return Op(0xbe);
        if (from64) return Op(0xbd);
        if (to64) return Op(0xbf);
        return;
      default:
        break;
    }
    Fail(c.ToString());
  }

  // --- Statements --------------------------------------------------------------------

  void Set2(const Operation& op, int output = 0) {
    SetLocal(variables_[first_variable_[graph_.Index(op).id()] + output].local);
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
        if (IsStackInput(descriptor_, input)) {
          Get(low_);
          Load32(frame_size_ + 4 * StackSlot(descriptor_, input));
        } else {
          int parameter = 0;
          for (size_t i = 0; i < input; ++i) {
            if (!IsStackInput(descriptor_, i)) ++parameter;
          }
          Get(parameter);
        }
        return Set2(op);
      }
      case Opcode::kFrameConstant:
        switch (op.Cast<FrameConstantOp>().kind) {
          case FrameConstantOp::Kind::kStackCheckOffset:
            I32Const(0);
            break;
          case FrameConstantOp::Kind::kFramePointer:
            Get(low_);
            I32Const(FromFp(0));
            Op(0x6a);
            break;
          case FrameConstantOp::Kind::kParentFramePointer:
            Get(parent_fp_);
            break;
        }
        return Set2(op);
      case Opcode::kStackSlot:
        Get(low_);
        I32Const(FromFp(-16) - stack_slots_[graph_.Index(op).id()]);
        Op(0x6a);
        I32Const(~7);
        Op(0x71);
        return Set2(op);
      case Opcode::kStackPointerGreaterThan:
        Get(low_);
        Push(op.input(0));
        Op(0x4b);
        return Set2(op);
      case Opcode::kOverflowCheckedBinop: {
        const OverflowCheckedBinopOp& b = op.Cast<OverflowCheckedBinopOp>();
        using K = OverflowCheckedBinopOp::Kind;
        if (b.rep != WordRepresentation::Word32()) return Fail(op.ToString());
        if (b.kind == K::kSignedMul) {
          uint32_t t = AcquireTemp(kI64);
          Push(b.left());
          Op(0xac);
          Push(b.right());
          Op(0xac);
          Op(0x7e);
          Tee(t);
          Op(0xa7);
          Tee(LocalOf(op, 0));
          Op(0xac);
          Get(t);
          Op(0x52);
          ReleaseTemp(kI64, t);
          return Set2(op, 1);
        }
        bool sub = b.kind == K::kSignedSub;
        Operands t = PushBoth(op, kI32);
        uint32_t r = LocalOf(op, 0);
        Get(t.a);
        Get(t.b);
        Op(sub ? 0x6b : 0x6a);
        SetLocal(r);
        // Overflow: the sign of the result is wrong.
        Get(t.a);
        Get(r);
        Op(0x73);
        Get(sub ? t.a : t.b);
        Get(sub ? t.b : r);
        Op(0x73);
        Op(0x71);
        I32Const(0);
        Op(0x48);
        Release(t, kI32);
        return Set2(op, 1);
      }
      case Opcode::kOverflowCheckedUnary: {
        // The absolute value.
        Push(op.input(0));
        uint32_t t = AcquireTemp(kI32), r = LocalOf(op, 0);
        SetLocal(t);
        I32Const(0);
        Get(t);
        Op(0x6b);
        Get(t);
        Get(t);
        I32Const(0);
        Op(0x48);
        Op(0x1b);
        Tee(r);
        I32Const(0);
        Op(0x48);
        ReleaseTemp(kI32, t);
        return Set2(op, 1);
      }
      case Opcode::kWord32PairBinop: {
        const Word32PairBinopOp& b = op.Cast<Word32PairBinopOp>();
        using K = Word32PairBinopOp::Kind;
        PushPair(op.input(0), op.input(1));
        if (b.kind == K::kAdd || b.kind == K::kSub || b.kind == K::kMul) {
          PushPair(op.input(2), op.input(3));
          Op(b.kind == K::kAdd ? 0x7c : b.kind == K::kSub ? 0x7d : 0x7e);
        } else {
          Push(op.input(2));
          Op(0xad);
          Op(b.kind == K::kShiftLeft              ? 0x86
             : b.kind == K::kShiftRightArithmetic ? 0x87
                                                  : 0x88);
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
        uint32_t x = AcquireTemp(kF64);
        Tee(x);
        F64Const(base::bit_cast<uint64_t>(is_signed ? -2147483649.0 : -1.0));
        Op(0x64);
        Get(x);
        F64Const(base::bit_cast<uint64_t>(is_signed ? 2147483648.0
                                                    : 4294967296.0));
        Op(0x63);
        Op(0x71);
        Set2(op, 1);
        Get(x);
        Saturate(true, is_signed, false);
        ReleaseTemp(kF64, x);
        return Set2(op, 0);
      }
      case Opcode::kLoad: {  // Atomic ones.
        const LoadOp& l = op.Cast<LoadOp>();
        if (l.loaded_rep.SizeInBytes() != 4) return Fail(op.ToString());
        uint32_t offset =
            PushAddress(l.base(), l.index(), l.element_size_log2, l.offset,
                        l.kind.tagged_base);
        Op(0xfe);
        Memory(0x10, 2, offset);
        return Set2(op);
      }
      case Opcode::kStore:
        return EmitStoreOperation(op.Cast<StoreOp>());
      case Opcode::kMemoryBarrier:
        Op(0xfe);
        Op(0x03);
        return Op(0x00);
      case Opcode::kCall:
        return EmitCall(block, op.Cast<CallOp>(), next);
      case Opcode::kCatchBlockBegin:
        Get(exception_);
        return Set2(op);
      case Opcode::kDeoptimizeIf: {
        const DeoptimizeIfOp& d = op.Cast<DeoptimizeIfOp>();
        Push(d.condition());
        if (d.negated) Op(0x45);
        Open(0x04);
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
        Open(0x04);
        Branch(block, *b.if_true);
        Else();
        Branch(block, *b.if_false);
        return Close();
      }
      case Opcode::kSwitch:
        return EmitSwitch(block, op.Cast<SwitchOp>());
      case Opcode::kReturn: {
        const ReturnOp& r = op.Cast<ReturnOp>();
        if (r.return_values().size() != 1) return Fail("return");
        Push(r.return_values()[0]);
        Leave();
        return Op(0x0f);
      }
      case Opcode::kUnreachable:
      case Opcode::kDebugBreak:
        return Op(0x00);
      default:
        return Fail(op.ToString());
    }
  }

  void SetPair(uint32_t low, uint32_t high) {
    uint32_t t = AcquireTemp(kI64);
    Tee(t);
    Op(0xa7);
    SetLocal(low);
    Get(t);
    I64Const(32);
    Op(0x88);
    Op(0xa7);
    SetLocal(high);
    ReleaseTemp(kI64, t);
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
      for (uint32_t i = 0; i <= n; ++i) Open(0x02);
      Push(s.input());
      I32Const(low);
      Op(0x6b);
      Op(0x0e);
      U32(static_cast<uint32_t>(range));
      std::vector<uint32_t> table(range, n);
      for (uint32_t i = 0; i < n; ++i) table[s.cases[i].value - low] = i;
      for (uint32_t t : table) U32(t);
      U32(n);
      for (uint32_t i = 0; i < n; ++i) {
        Close();
        Branch(block, *s.cases[i].destination);
      }
      Close();
      return Branch(block, *s.default_case);
    }
    Push(s.input());
    uint32_t t = AcquireTemp(kI32);
    SetLocal(t);
    for (const SwitchOp::Case& c : s.cases) {
      Get(t);
      I32Const(c.value);
      Op(0x46);
      Open(0x04);
      Branch(block, *c.destination);
      Close();
    }
    ReleaseTemp(kI32, t);
    Branch(block, *s.default_case);
  }

  void EmitStoreOperation(const StoreOp& s) {
    if (s.kind.is_atomic && s.stored_rep.SizeInBytes() != 4) {
      return Fail(s.ToString());
    }
    uint32_t offset = PushAddress(s.base(), s.index(), s.element_size_log2,
                                  s.offset, s.kind.tagged_base);
    bool barrier = s.write_barrier != WriteBarrierKind::kNoWriteBarrier &&
                   s.write_barrier != WriteBarrierKind::kAssertNoWriteBarrier;
    uint32_t address = 0, value = 0;
    if (barrier) {
      address = AcquireTemp(kI32);
      Tee(address);
    }
    Push(s.value());
    if (barrier) {
      value = AcquireTemp(kI32);
      Tee(value);
    }
    if (s.kind.is_atomic) {
      Op(0xfe);
      Memory(0x17, 2, offset);
    } else {
      EmitStore(s.stored_rep, offset);
    }
    if (!barrier) return;
    // Most values aren't in a page that anybody tracks pointers to or from.
    Get(value);
    I32Const(1);
    Op(0x71);
    Open(0x04);
    uint32_t object = AcquireTemp(kI32);
    Push(s.base());
    Tee(object);
    I32Const(static_cast<int32_t>(~MemoryChunk::GetAlignmentMaskForAssembler()));
    Op(0x71);
    Load32(kMemoryChunkFlagsOffset);
    I32Const(static_cast<int32_t>(
        MemoryChunk::kPointersFromHereAreInterestingMask));
    Op(0x71);
    Open(0x04);
    Get(object);
    Get(address);
    if (offset) {
      I32Const(offset);
      Op(0x6a);
    }
    Get(value);
    CallSlot(s.write_barrier == WriteBarrierKind::kEphemeronKeyWriteBarrier
                 ? FunctionSlot(v8_ephemeron_barrier)
                 : FunctionSlot(v8_barrier),
             MakeType({kI32, kI32, kI32}, {}));
    Close();
    Close();
    ReleaseTemp(kI32, object);
    ReleaseTemp(kI32, address);
    ReleaseTemp(kI32, value);
  }

  // --- Calls ---------------------------------------------------------------------------

  // The type of the C++ function of a builtin, and the registers that its
  // parameters stand for. Call sites may narrow or widen a builtin's own
  // descriptor, and list its parameters in another order.
  struct Callee {
    Bytes parameters, results;
    std::vector<LinkageLocation> locations;
  };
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
      callee.results.push_back(kI64);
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
    return CalleeOf(
        Linkage::GetStubCallDescriptor(info_->zone(), i,
                                       i.GetStackParameterCount(),
                                       CallDescriptor::kNoFlags,
                                       Operator::kNoProperties),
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
      Get(low_);
      Get(variables_[v].local);
      int offset = RawSlot(i++);
      switch (TypeOf(variables_[v].rep)) {
        case kI32: Store32(offset); break;
        case kI64: Memory(0x37, 3, offset); break;
        case kF32: Memory(0x38, 2, offset); break;
        case kF64: Memory(0x39, 3, offset); break;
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

  static constexpr uint32_t kThrown = 3;

  void ReturnCallDeoptimizer() {
    I32Const(FunctionSlot(v8_deoptimize));
    Op(0x13);
    U32(TypeIndex(MakeType({kI32, kI32, kI32, kI32}, {kI32})));
    U32(0);
  }

  void EmitEagerDeopt(OpIndex state, const DeoptimizeParameters* parameters) {
    EmitRawValues(state, true);
    std::vector<int> raw = RawValues(state, true);
    I32Const(static_cast<int>(DeoptimizeKind::kEager));
    PatchedConst(Patch::kEager, static_cast<int>(function_->eager.size()));
    I32Const(0);
    I32Const(0);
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
      call = function_->calls++;
      for (size_t i = 0; i < spills.size(); ++i) {
        Get(low_);
        Get(variables_[spills[i]].local);
        Store32(SpillSlot(static_cast<int>(i)));
      }
      int sp = SpillSlot(static_cast<int>(spills.size()) +
                         StackParameterCount(d) - 1);
      for (size_t i = 0; i < op.arguments().size(); ++i) {
        if (!IsStackInput(d, i + 1)) continue;
        Get(low_);
        Push(op.arguments()[i]);
        Store32(sp + 4 * StackSlot(d, i + 1));
      }
      I32Const(0);
      Get(low_);
      if (sp) {
        I32Const(sp);
        Op(0x6a);
      }
      Store32(info_->wasm().sp_address);
      Get(low_);
      PatchedConst(Patch::kCall, call);
      Store32(FromFp(4));
    }
    // Before the call, since a catch block may be written inside of it.
    int exit = static_cast<int>(function_->lazy.size());
    if (!c_call && op.HasFrameState()) {
      std::vector<int> raw = RawValues(op.frame_state().value(), false);
      OpIndex state = op.frame_state().value();
      const FrameStateInfo& info =
          graph_.Get(state).Cast<FrameStateOp>().data->frame_state_info;
      size_t results = info.state_combine().IsOutputIgnored()
                           ? 0
                           : op.results_rep().size();
      function_->lazy.push_back(
          {Translate(state, FeedbackSource(), static_cast<int>(results), false,
                     [&](int v) {
                       if (variables_[v].tagged < 0) {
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
      Open(0x02);
      Open(0x06);  // try
      EmitCallInstruction(op, d);
      Op(0x0c);
      U32(1);
      Op(0x19);  // catch_all
      Get(low_);
      I32Const(FromFp(0));
      Op(0x6a);
      CallSlot(FunctionSlot(v8_handles), MakeType({kI32}, {kI32}));
      Op(0x45);
      Open(0x04);
      Op(0x09);  // rethrow
      U32(1);
      Close();
      Close();
      Get(native_sp_);
      CallSlot(FunctionSlot(v8_set_native_sp), MakeType({kI32}, {}));
      SetFp();
      StoreRawSize(false);
      CallSlot(FunctionSlot(v8_take_exception), MakeType({}, {kI32}));
      SetLocal(exception_);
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
        return i < op.results_rep().size() ? LocalOf(op, static_cast<int>(i))
                                           : exception_;
      };
      EmitLazyCheck(op, call, exit, result(0), result(1),
                    static_cast<uint32_t>(DeoptimizeKind::kLazy));
    }
    EmitReloads(spills, reloads);
  }

  void EmitReloads(const std::vector<int>& spills, size_t count) {
    for (size_t i = 0; i < count; ++i) {
      Get(low_);
      Load32(SpillSlot(static_cast<int>(i)));
      SetLocal(variables_[spills[i]].local);
    }
  }

  // If V8 has deoptimized the function during the call, it has changed the pc
  // in the frame to the one of the exit.
  void EmitLazyCheck(const CallOp& op, int call, int exit, uint32_t r0, uint32_t r1,
                     uint32_t kind) {
    Get(low_);
    Load32(FromFp(4));
    PatchedConst(Patch::kCall, call);
    Op(0x47);
    Open(0x04);
    EmitLazyDeopt(op, exit, r0, r1, kind);
    Close();
  }
  void EmitLazyDeopt(const CallOp& op, int exit, uint32_t r0, uint32_t r1,
                     uint32_t kind) {
    EmitRawValues(op.frame_state().value(), false);
    I32Const(kind);
    PatchedConst(Patch::kLazy, exit);
    for (uint32_t r : {r0, r1}) {
      if (locals_[r - kParameters] == kI32) {
        Get(r);
      } else {
        I32Const(0);
      }
    }
    ReturnCallDeoptimizer();
  }

  void EmitCallInstruction(const CallOp& op, const CallDescriptor* d) {
    const ConstantOp* constant = AsConstant(op.callee());
    Builtin builtin = Builtin::kNoBuiltinId;
    if (constant && constant->kind == ConstantOp::Kind::kHeapObject) {
      isolate_->builtins()->IsBuiltinHandle(constant->handle(), &builtin);
    }
    bool with_target = d->IsJSFunctionCall();
    Callee callee = builtin != Builtin::kNoBuiltinId
                        ? BuiltinCallee(builtin, d)
                        : CalleeOf(d, with_target);
    if (IsPlainC(d) && d->ReturnCount() == 0) callee.results = {kI32};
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
          if (callee.parameters[p] != kI32) return Fail("missing argument");
          I32Const(0);
        }
      }
    }
    if (builtin != Builtin::kNoBuiltinId) {
      I32Const(static_cast<int32_t>(CppBuiltinStart(builtin)));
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
          I32Const(kJSDispatchTableEntrySizeLog2);
          Op(0x74);
          uint32_t base = static_cast<uint32_t>(
              ExternalReference::js_dispatch_table_address(isolate_).address());
          Load32(base + JSDispatchEntry::kEntrypointOffset);
          break;
        }
        default:
          return Fail(std::string("call to ") + d->debug_name());
      }
    }
    CallIndirect(MakeType(callee.parameters, callee.results));
    size_t results = op.results_rep().size();
    if (callee.results.empty()) {
      for (size_t i = 0; i < results; ++i) {
        I32Const(0);
        Set2(op, static_cast<int>(i));
      }
    } else if (results == 0) {
      Op(0x1a);
    } else if (results == 2) {
      if (callee.results[0] != kI64) return Fail("results");
      SetPair(LocalOf(op, 0), LocalOf(op, 1));
    } else {
      if (callee.results[0] == kI64) Op(0xa7);
      Set2(op);
    }
  }

  // --- Deoptimization data ---------------------------------------------------------------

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
    int index = t.BeginTranslation(CountFrames(state, false),
                                   CountFrames(state, true), feedback.IsValid());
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
        t.BeginJavaScriptBuiltinContinuationWithCatchFrame(
            info.bailout_id(), literal, parameters);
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
            return TranslateLiteral(DeoptimizationLiteral(IndirectHandle<Object>(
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
          if (!IsAnyTagged(rep) ||
              (isolate_->roots_table().IsRootHandle(constant->handle(),
                                                    &root) &&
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

  // --- The module --------------------------------------------------------------------------

  void BuildModule() {
    uint32_t own =
        TypeIndex(MakeType({kI32, kI32, kI32, kI32}, {kI32}));
    std::vector<Function> functions = {
        {own, std::move(locals_), std::move(code_)}};
    function_->module = wasm_chunk::BuildModule(type_order_, &functions);
    for (Patch& p : function_->patches) p.position += functions[0].code_at;
  }

  static constexpr uint32_t kParameters = 4;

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
  int tagged_count_ = 0;
  std::vector<Set> live_in_;
  // What each call has to reload, and what it only stores for the deoptimizer.
  std::map<const Operation*, std::vector<int>> reloads_, spill_only_;

  int stack_slot_bytes_ = 0;
  std::map<uint32_t, int> stack_slots_;
  int raw_size_ = 0;
  int frame_size_ = 0;

  Bytes code_;
  std::vector<uint8_t> locals_;
  std::map<uint8_t, std::vector<uint32_t>> free_temps_;
  uint32_t low_ = 0, parent_fp_ = 0, exception_ = 0, native_sp_ = 0;
  bool catches_ = false;
  std::vector<Label> labels_;
  int depth_ = 0;
  std::map<Bytes, uint32_t> types_;
  std::vector<Bytes> type_order_;
};

DirectHandle<DeoptimizationData> NewDeoptimizationData(
    Isolate* isolate, OptimizedCompilationInfo* info, WasmFunction* f,
    int deopt_start) {
  int count = static_cast<int>(f->eager.size() + f->lazy.size());
  if (count == 0 && !info->is_osr()) return DeoptimizationData::Empty(isolate);
  Factory* factory = isolate->factory();
  DirectHandle<DeoptimizationData> data = DeoptimizationData::New(isolate, count);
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
      .set_deoptimization_data(
          indirect_handle(NewDeoptimizationData(isolate, info, f.get(),
                                                deopt_start),
                          isolate));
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
    constants.push_back(static_cast<uint32_t>(
        it.rinfo()->constant_pool_entry_address()));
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
        value += deopt_start +
                 (static_cast<int>(f->eager.size()) + p.index + 1) * 2 *
                     kInstrSize;
        break;
      case Patch::kConstant:
        value = constants[p.index];
        break;
    }
    int64_t rest = static_cast<int32_t>(value);
    for (int i = 0; i < 5; ++i) {
      f->module[p.position + i] =
          (rest & 0x7f) | (i < 4 ? 0x80 : 0);
      rest >>= 7;
    }
  }
  Address slot = Load(f->module, 1);
  if (slot == kNullAddress) return {};
  *reinterpret_cast<uint32_t*>(start) = static_cast<uint32_t>(slot);
  UnloadWithCode(isolate, code, slot, 1, f->module.size());
  return code;
}

}  // namespace v8::internal::compiler::turboshaft

#else

namespace v8::internal::compiler::turboshaft {
void PrepareWasmFunction(OptimizedCompilationInfo*) { UNREACHABLE(); }
bool WriteWasmFunction(PipelineData*, const CallDescriptor*) { UNREACHABLE(); }
MaybeIndirectHandle<Code> FinishWasmFunction(PipelineData*) { UNREACHABLE(); }
}  // namespace v8::internal::compiler::turboshaft

#endif  // V8_HOST_ARCH_WASM32
