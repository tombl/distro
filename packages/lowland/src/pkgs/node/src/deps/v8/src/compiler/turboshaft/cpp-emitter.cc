// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Writes the graph of a builtin or bytecode handler as a C++ function, for
// targets where V8 can't bring its own machine code, such as WebAssembly. See
// src/builtins/cpp/README.md for the conventions the code relies on.

#include "src/compiler/turboshaft/cpp-emitter.h"

#include <cinttypes>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <map>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include "src/base/platform/mutex.h"
#include "src/builtins/builtins-inl.h"
#include "src/builtins/constants-table-builder.h"
#include "src/codegen/interface-descriptors-inl.h"
#include "src/codegen/macro-assembler-base.h"
#include "src/codegen/optimized-compilation-info.h"
#include "src/compiler/linkage.h"
#include "src/compiler/turboshaft/graph.h"
#include "src/compiler/turboshaft/operations.h"
#include "src/compiler/turboshaft/phase.h"
#include "src/execution/isolate-data.h"
#include "src/execution/isolate.h"
#include "src/roots/roots-inl.h"

namespace v8::internal::compiler::turboshaft {

namespace {

base::Mutex output_mutex;
std::map<Builtin, std::string>& Output() {
  static base::LeakyObject<std::map<Builtin, std::string>> output;
  return *output.get();
}

const char* CType(RegisterRepresentation rep) {
  switch (rep.value()) {
    case RegisterRepresentation::Enum::kWord32:
    case RegisterRepresentation::Enum::kTagged:
      return "u32";
    case RegisterRepresentation::Enum::kWord64:
      return "u64";
    case RegisterRepresentation::Enum::kFloat32:
      return "f32";
    case RegisterRepresentation::Enum::kFloat64:
      return "f64";
    default:
      UNREACHABLE();
  }
}

const char* CType(MachineRepresentation rep) {
  switch (rep) {
    case MachineRepresentation::kNone:
      return "void";
    case MachineRepresentation::kWord64:
      return "u64";
    case MachineRepresentation::kFloat32:
      return "f32";
    case MachineRepresentation::kFloat64:
      return "f64";
    default:
      return "u32";
  }
}

const char* CType(MemoryRepresentation rep) {
  switch (rep.value()) {
    case MemoryRepresentation::Enum::kInt8:
      return "i8";
    case MemoryRepresentation::Enum::kUint8:
      return "u8";
    case MemoryRepresentation::Enum::kInt16:
      return "i16";
    case MemoryRepresentation::Enum::kUint16:
      return "u16";
    case MemoryRepresentation::Enum::kInt64:
    case MemoryRepresentation::Enum::kUint64:
      return "u64";
    case MemoryRepresentation::Enum::kFloat32:
      return "f32";
    case MemoryRepresentation::Enum::kFloat64:
      return "f64";
    case MemoryRepresentation::Enum::kFloat16:
    case MemoryRepresentation::Enum::kSimd128:
    case MemoryRepresentation::Enum::kSimd256:
      UNREACHABLE();
    default:
      return "u32";
  }
}

// Two words come back as one u64, and anything else as itself.
std::string ReturnType(const CallDescriptor* d) {
  if (d->ReturnCount() == 0) return "void";
  if (d->ReturnCount() == 1) {
    return CType(d->GetReturnType(0).representation());
  }
  // Only wrappers in machine code can use the results of the generic WebAssembly
  // wrappers.
  if (d->ReturnCount() > 2) return "void";
  for (int i = 0; i < 2; ++i) {
    CHECK_EQ(0, strcmp(CType(d->GetReturnType(i).representation()), "u32"));
  }
  return "u64";
}

// Generated code is also called by address, so the kind doesn't tell.
bool IsPlainC(const CallDescriptor* d) {
  return d->IsCFunctionCall() && (d->flags() & CallDescriptor::kNoAllocate);
}

bool IsStackInput(const CallDescriptor* d, size_t input) {
  return d->GetInputLocation(input).IsCallerFrameSlot() && !IsPlainC(d);
}

// Input 0 is the target. It only is a parameter for JS linkage, which passes
// the closure there.
// A dispatch doesn't pass a context, though the handlers' descriptors have one.
size_t InputCount(const CallDescriptor* d, Builtin callee) {
  bool handler = Builtins::IsBuiltinId(callee) &&
                 Builtins::KindOf(callee) == Builtins::BCH;
  return d->InputCount() - (handler ? 1 : 0);
}

std::string ParameterTypes(const CallDescriptor* d, bool with_target,
                           Builtin callee = Builtin::kNoBuiltinId) {
  std::string result;
  for (size_t i = with_target ? 0 : 1; i < InputCount(d, callee); ++i) {
    if (IsStackInput(d, i)) continue;
    if (!result.empty()) result += ", ";
    result += CType(d->GetInputType(i).representation());
  }
  return result;
}

class CppEmitter {
 public:
  CppEmitter(PipelineData* data, const CallDescriptor* descriptor,
             Builtin builtin)
      : isolate_(data->isolate()),
        graph_(data->graph()),
        descriptor_(descriptor),
        builtin_(builtin),
        js_linkage_(descriptor->IsJSFunctionCall()) {}

  std::string Emit() {
    CollectVariables();
    ComputeLiveness();
    for (const Block& block : graph_.blocks()) EmitBlock(block);

    // Slots are aligned down to 8 bytes, which may cost another word.
    if (raw_slots_) raw_slots_ += 8;

    std::ostringstream o;
    o << ReturnType(descriptor_) << " Builtins_" << Builtins::name(builtin_)
      << "(";
    bool first = true;
    for (size_t i = js_linkage_ ? 0 : 1; i < InputCount(descriptor_, builtin_);
         ++i) {
      if (IsStackInput(descriptor_, i)) continue;
      o << (first ? "" : ", ")
        << CType(descriptor_->GetInputType(i).representation()) << " p" << i;
      first = false;
    }
    o << ") {\n";
    if (uses_root_) o << "  const u32 root = v8_root;\n";
    o << "  const u32 parent_fp = v8_fp, entry_sp = v8_sp;\n";
    if (needs_frame_) {
      o << "  NATIVE_FRAME(320);\n";
      // The layout V8 expects: return address, saved fp, then the fixed part.
      // The return address slot holds this function itself: the stack walker
      // looks for a frame's code in the frame.
      o << "  const u32 fp = entry_sp - 8;\n"
        << "  M(u32, fp + 4) = (u32)&Builtins_" << Builtins::name(builtin_)
        << "; M(u32, fp) = parent_fp;\n";
      if (js_linkage_) {
        size_t last = descriptor_->InputCount() - 1;
        o << "  M(u32, fp - 4) = p" << last << "; M(u32, fp - 8) = p0;"
          << " M(u32, fp - 12) = p" << ArgcInput() << ";\n"
          << "  const u32 raw_at = fp - 16, raw = " << raw_slots_ << ";\n"
          << "  const u32 base = raw_at - raw;\n";
      } else {
        o << "  M(u32, fp - 4) = "
          << StackFrame::TypeToMarker(StackFrame::STUB) << ";\n"
          << "  const u32 raw_at = fp - 8, raw = " << raw_slots_ << ";\n"
          << "  const u32 base = raw_at - raw;\n";
      }
      o << "  M(u32, raw_at) = raw; v8_fp = fp;\n";
    }
    for (const Variable& v : variables_) {
      o << "  " << CType(v.rep) << " " << v.name << ";\n";
    }
    if (has_catch_) o << "  u32 exception;\n";
    o << body_.str() << "}\n";
    return o.str();
  }

 private:
  struct Variable {
    std::string name;
    RegisterRepresentation rep;
    bool tagged() const { return rep == RegisterRepresentation::Tagged(); }
  };

  size_t ArgcInput() const {
    for (size_t i = 0; i < descriptor_->InputCount(); ++i) {
      if (IsStackInput(descriptor_, i)) continue;
      if (descriptor_->GetInputLocation(i).AsRegister() ==
          kJavaScriptCallArgCountRegister.code()) {
        return i;
      }
    }
    UNREACHABLE();
  }

  static bool IsCall(const Operation& op) { return op.Is<CallOp>(); }

  // Every output of an operation is a variable. Clang puts them back into SSA.
  base::Vector<const RegisterRepresentation> Outputs(const Operation& op) {
    if (const CallOp* call = op.TryCast<CallOp>()) return call->results_rep();
    if (op.Is<MakeTupleOp>()) return {};
    return op.outputs_rep();
  }

  void CollectVariables() {
    for (const Block& block : graph_.blocks()) {
      for (const Operation& op : graph_.operations(block)) {
        OpIndex index = graph_.Index(op);
        auto reps = Outputs(op);
        if (reps.size() == 0) continue;
        first_variable_[index.id()] = static_cast<int>(variables_.size());
        for (size_t i = 0; i < reps.size(); ++i) {
          std::string name = "v" + std::to_string(index.id());
          if (reps.size() > 1) name += "_" + std::to_string(i);
          variables_.push_back({name, reps[i]});
        }
      }
    }
  }

  int VariableIndex(OpIndex index, int output = 0) const {
    const Operation& op = graph_.Get(index);
    if (const MakeTupleOp* tuple = op.TryCast<MakeTupleOp>()) {
      return VariableIndex(tuple->input(output));
    }
    auto it = first_variable_.find(index.id());
    CHECK_WITH_MSG(it != first_variable_.end(), op.ToString().c_str());
    return it->second + output;
  }
  std::string V(OpIndex index, int output = 0) const {
    return variables_[VariableIndex(index, output)].name;
  }

  template <typename F>
  void ForEachUse(const Operation& op, F f) {
    if (op.Is<PhiOp>() || op.Is<MakeTupleOp>()) return;
    if (const ProjectionOp* p = op.TryCast<ProjectionOp>()) {
      f(VariableIndex(p->input(), p->index));
      return;
    }
    if (op.Is<DidntThrowOp>()) {
      OpIndex call = op.Cast<DidntThrowOp>().throwing_operation();
      for (size_t i = 0; i < Outputs(op).size(); ++i) {
        f(VariableIndex(call, static_cast<int>(i)));
      }
      return;
    }
    if (op.Is<CheckExceptionOp>()) return;
    for (OpIndex input : op.inputs()) {
      const Operation& def = graph_.Get(input);
      if (def.Is<FrameStateOp>() || def.Is<MakeTupleOp>()) continue;
      if (first_variable_.count(input.id())) f(VariableIndex(input));
    }
  }

  base::SmallVector<const Block*, 4> Successors(const Block& block) {
    base::SmallVector<const Block*, 4> result;
    for (Block* s : SuccessorBlocks(block, graph_)) result.push_back(s);
    return result;
  }

  void UsesOfPhis(const Block& from, const Block& to, std::vector<bool>* live) {
    int predecessor = to.GetPredecessorIndex(&from);
    for (const Operation& op : graph_.operations(to)) {
      if (const PhiOp* phi = op.TryCast<PhiOp>()) {
        (*live)[VariableIndex(phi->input(predecessor))] = true;
      }
    }
  }

  void Transfer(const Operation& op, std::vector<bool>* live) {
    auto it = first_variable_.find(graph_.Index(op).id());
    if (it != first_variable_.end()) {
      for (size_t i = 0; i < Outputs(op).size(); ++i) {
        (*live)[it->second + i] = false;
      }
    }
    ForEachUse(op, [&](int v) { (*live)[v] = true; });
  }

  std::vector<bool> LiveOut(const Block& block) {
    std::vector<bool> live(variables_.size());
    for (const Block* s : Successors(block)) {
      const std::vector<bool>& in = live_in_[s->index().id()];
      for (size_t i = 0; i < in.size(); ++i) {
        if (in[i]) live[i] = true;
      }
      UsesOfPhis(block, *s, &live);
    }
    return live;
  }

  std::vector<const Operation*> OperationsOf(const Block& block) {
    std::vector<const Operation*> ops;
    for (const Operation& op : graph_.operations(block)) ops.push_back(&op);
    return ops;
  }

  void ComputeLiveness() {
    live_in_.assign(graph_.block_count(),
                    std::vector<bool>(variables_.size()));
    bool changed = true;
    while (changed) {
      changed = false;
      for (int b = static_cast<int>(graph_.block_count()) - 1; b >= 0; --b) {
        const Block& block = graph_.Get(BlockIndex(b));
        std::vector<bool> live = LiveOut(block);
        std::vector<const Operation*> ops = OperationsOf(block);
        for (size_t i = ops.size(); i-- > 0;) Transfer(*ops[i], &live);
        if (live != live_in_[b]) {
          live_in_[b] = std::move(live);
          changed = true;
        }
      }
    }
  }

  void EmitBlock(const Block& block) {
    std::vector<const Operation*> ops = OperationsOf(block);
    // The tagged variables that outlive each call, which the GC may move.
    std::map<const Operation*, std::vector<int>> spills;
    std::vector<bool> live = LiveOut(block);
    for (size_t i = ops.size(); i-- > 0;) {
      const Operation& op = *ops[i];
      if (IsCall(op)) {
        // With a handler the results aren't set on the exceptional path.
        std::vector<int>& list = spills[&op];
        int first = -1, count = 0;
        auto it = first_variable_.find(graph_.Index(op).id());
        if (it != first_variable_.end()) {
          first = it->second;
          count = static_cast<int>(Outputs(op).size());
        }
        for (int v = 0; v < static_cast<int>(live.size()); ++v) {
          if (live[v] && variables_[v].tagged() &&
              !(v >= first && v < first + count)) {
            list.push_back(v);
          }
        }
      }
      Transfer(op, &live);
    }
    body_ << "B" << block.index().id() << ":;\n";
    for (size_t i = 0; i < ops.size(); ++i) {
      const Operation* next = i + 1 < ops.size() ? ops[i + 1] : nullptr;
      EmitOperation(block, *ops[i], next, spills[ops[i]]);
    }
  }

  void EmitGoto(const Block& from, const Block& to) {
    int predecessor = to.GetPredecessorIndex(&from);
    std::string load, store;
    int n = 0;
    for (const Operation& op : graph_.operations(to)) {
      if (const PhiOp* phi = op.TryCast<PhiOp>()) {
        std::string dst = V(graph_.Index(op));
        std::string src = V(phi->input(predecessor));
        if (dst == src) continue;
        std::string t = "t" + std::to_string(n++);
        load += std::string(CType(phi->rep)) + " " + t + " = " + src + "; ";
        store += dst + " = " + t + "; ";
      }
    }
    body_ << "  { " << load << store << "goto B" << to.index().id() << "; }\n";
  }

  void Set(const Operation& op, const std::string& value) {
    body_ << "  " << V(graph_.Index(op)) << " = " << value << ";\n";
  }

  std::string Root(int64_t offset) {
    uses_root_ = true;
    return "root + (" + std::to_string(offset) + ")";
  }

  std::string HeapConstant(Handle<HeapObject> object) {
    Builtin builtin;
    RootIndex root_index;
    if (isolate_->roots_table().IsRootHandle(object, &root_index)) {
      return "M(u32, " +
             Root(MacroAssemblerBase::RootRegisterOffsetForRootIndex(
                 root_index)) +
             ")";
    }
    if (isolate_->builtins()->IsBuiltinHandle(object, &builtin)) {
      return "M(u32, " +
             Root(MacroAssemblerBase::RootRegisterOffsetForBuiltin(builtin)) +
             ")";
    }
    if (object.is_identical_to(isolate_->factory()->self_reference_marker())) {
      return "M(u32, " +
             Root(MacroAssemblerBase::RootRegisterOffsetForBuiltin(builtin_)) +
             ")";
    }
    uint32_t index =
        isolate_->builtins_constants_table_builder()->AddObject(object);
    return "M(u32, M(u32, " +
           Root(MacroAssemblerBase::RootRegisterOffsetForRootIndex(
               RootIndex::kBuiltinsConstantsTable)) +
           ") + " +
           std::to_string(OFFSET_OF_DATA_START(FixedArray) - kHeapObjectTag +
                          index * kTaggedSize) +
           ")";
  }

  std::string External(const ExternalReference& reference) {
    if (MacroAssemblerBase::IsAddressableThroughRootRegister(isolate_,
                                                             reference)) {
      return "(" +
             Root(MacroAssemblerBase::RootRegisterOffsetForExternalReference(
                 isolate_, reference)) +
             ")";
    }
    return "M(u32, " +
           Root(MacroAssemblerBase::
                    RootRegisterOffsetForExternalReferenceTableEntry(
                        isolate_, reference)) +
           ")";
  }

  static std::string Hex(uint64_t bits, bool wide) {
    char buffer[32];
    snprintf(buffer, sizeof(buffer), wide ? "0x%" PRIx64 "ull" : "0x%" PRIx64 "u",
             bits);
    return buffer;
  }

  void EmitConstant(const ConstantOp& op) {
    std::string value;
    switch (op.kind) {
      case ConstantOp::Kind::kWord32:
        value = Hex(op.word32(), false);
        break;
      case ConstantOp::Kind::kWord64:
        value = Hex(op.word64(), true);
        break;
      case ConstantOp::Kind::kFloat32:
        value = "v8_bits_f32(" + Hex(op.float32().get_bits(), false) + ")";
        break;
      case ConstantOp::Kind::kFloat64:
        value = "v8_bits_f64(" + Hex(op.float64().get_bits(), true) + ")";
        break;
      case ConstantOp::Kind::kSmi:
        value = Hex(static_cast<uint32_t>(op.smi().ptr()), false);
        break;
      case ConstantOp::Kind::kTaggedIndex:
        value = Hex(static_cast<uint32_t>(TaggedIndex::FromIntptr(op.tagged_index()).ptr()), false);
        break;
      case ConstantOp::Kind::kExternal:
        value = External(op.external_reference());
        break;
      case ConstantOp::Kind::kHeapObject:
        value = HeapConstant(op.handle());
        break;
      default:
        value = "0";
        Unsupported("constant " + op.ToString());
    }
    Set(op, value);
  }

  std::string Address(OpIndex base, OptionalOpIndex index, int scale,
                      int offset, bool tagged_base) {
    std::string a = V(base);
    if (index.valid()) {
      a += " + (" + V(index.value()) + " << " + std::to_string(scale) + ")";
    }
    if (tagged_base) offset -= kHeapObjectTag;
    if (offset) a += " + (" + std::to_string(offset) + ")";
    return a;
  }

  // Calls fill the outgoing part of the frame: first the values the GC has to
  // see, then the stack arguments. Everything from `base` down to the stack
  // pointer is tagged.
  void EmitCall(const Block& block, const CallOp& op, const Operation* next,
                const std::vector<int>& spills) {
    const CallDescriptor* d = op.descriptor->descriptor;
    const CheckExceptionOp* check =
        next ? next->TryCast<CheckExceptionOp>() : nullptr;
    bool c_call = IsPlainC(d);
    // Plain C functions neither allocate nor call JavaScript.
    bool can_gc = !c_call;
    if (!c_call) needs_frame_ = true;

    if (!c_call) {
      int slot = 0;
      for (int v : spills) {
        body_ << "  M(u32, base - " << 4 * ++slot << ") = " << variables_[v].name
              << ";\n";
      }
      int stack = StackParameterCount(d);
      int sp = 4 * (slot + stack);
      for (size_t i = 0; i < op.arguments().size(); ++i) {
        if (!IsStackInput(d, i + 1)) continue;
        body_ << "  M(u32, base - " << sp - 4 * StackSlot(d, i + 1)
              << ") = " << V(op.arguments()[i]) << ";\n";
      }
      body_ << "  v8_sp = base - " << sp << ";\n";
    }
    std::string call = CallExpression(op.callee(), op.arguments(), d);
    size_t results = d->ReturnCount();
    std::string prefix, suffix;
    OpIndex self = graph_.Index(op);
    if (results == 1 && op.results_rep().size() == 1) {
      prefix = V(self) + " = ";
    } else if (results == 2) {
      prefix = "u64 r = ";
      suffix = " " + V(self, 0) + " = (u32)r; " + V(self, 1) +
               " = (u32)(r >> 32);";
    }
    std::string reload;
    if (can_gc) {
      int slot = 0;
      for (int v : spills) {
        reload += variables_[v].name + " = M(u32, base - " +
                  std::to_string(4 * ++slot) + "); ";
      }
    }
    if (check) {
      has_catch_ = true;
      body_ << "  M(u32, raw_at) = raw | v8_has_handler;\n"
            << "  try { " << prefix << call << ";" << suffix
            << " } catch (V8Unwind&) {\n"
            << "    if (!v8_handles(fp)) throw;\n"
            << "    v8_fp = fp; M(u32, raw_at) = raw; exception = "
            << "v8_take_exception(); " << reload << "\n";
      EmitGoto(block, *check->catch_block);
      body_ << "  }\n  M(u32, raw_at) = raw;\n  " << reload << "\n";
    } else {
      body_ << "  { " << prefix << call << ";" << suffix << " }\n";
      if (!reload.empty()) body_ << "  " << reload << "\n";
    }
  }

  static int StackSlot(const CallDescriptor* d, size_t input) {
    // Slot -1 is the lowest address.
    return -d->GetInputLocation(input).AsCallerFrameSlot() - 1;
  }
  static int StackParameterCount(const CallDescriptor* d) {
    int count = 0;
    for (size_t i = 1; i < d->InputCount(); ++i) {
      if (!IsStackInput(d, i)) continue;
      CHECK(CanBeTaggedPointer(d->GetInputType(i).representation()) ||
            IsAnyTagged(d->GetInputType(i).representation()));
      count = std::max(count, StackSlot(d, i) + 1);
    }
    return count;
  }

  std::string CallExpression(OpIndex callee, base::Vector<const OpIndex> args,
                             const CallDescriptor* d) {
    std::string target;
    const Operation& def = graph_.Get(callee);
    const ConstantOp* constant = def.TryCast<ConstantOp>();
    Builtin builtin;
    std::string type =
        (IsPlainC(d) && d->ReturnCount() == 0 ? "u32" : ReturnType(d)) +
        "(*)(" + ParameterTypes(d, d->IsJSFunctionCall()) + ")";
    if (constant && constant->kind == ConstantOp::Kind::kHeapObject &&
        isolate_->builtins()->IsBuiltinHandle(constant->handle(), &builtin)) {
      target = std::string("Builtins_") + Builtins::name(builtin);
      // Some call sites narrow or widen a builtin's own signature.
      target = "V8_DIRECT((" + type + "), " + target + ")";
    } else {
      switch (d->kind()) {
        case CallDescriptor::kCallCodeObject:
          target = "((" + type + ")v8_code_entry(" + V(callee) + "))";
          break;
        case CallDescriptor::kCallBuiltinPointer:
          target = "((" + type + ")v8_builtin_entry(" + V(callee) + "))";
          break;
        case CallDescriptor::kCallAddress:
          target = "((" + type + ")" + V(callee) + ")";
          break;
        default:
          target = "((" + type + ")0)";
          Unsupported(std::string("call to ") + d->debug_name());
      }
    }
    std::string list;
    for (size_t i = 0; i < args.size(); ++i) {
      if (IsStackInput(d, i + 1)) continue;
      if (!list.empty()) list += ", ";
      list += V(args[i]);
    }
    return target + "(" + list + ")";
  }

  void EmitTailCall(const TailCallOp& op) {
    const CallDescriptor* d = op.descriptor->descriptor;
    // Stack arguments that a tail call passes replace the incoming ones, and
    // the stack pointer moves if there aren't as many.
    int moved = 4 * (StackParameterCount(descriptor_) - StackParameterCount(d));
    for (size_t i = 0; i < op.arguments().size(); ++i) {
      if (IsStackInput(d, i + 1)) {
        body_ << "  M(u32, entry_sp + " << moved + 4 * StackSlot(d, i + 1)
              << ") = " << V(op.arguments()[i]) << ";\n";
      }
    }
    // Clang only guarantees tail calls between functions of the same type. The
    // others just use more stack. Calls to JavaScript matter the most, so those
    // builtins have a variant with the type of a bytecode handler.
    Builtin callee;
    const ConstantOp* constant =
        graph_.Get(op.callee()).TryCast<ConstantOp>();
    if (Builtins::KindOf(builtin_) == Builtins::BCH && constant &&
        constant->kind == ConstantOp::Kind::kHeapObject &&
        isolate_->builtins()->IsBuiltinHandle(constant->handle(), &callee) &&
        (callee == Builtin::kCall_ReceiverIsAny ||
         callee == Builtin::kCall_ReceiverIsNullOrUndefined ||
         callee == Builtin::kCall_ReceiverIsNotNullOrUndefined)) {
      body_ << "  LEAVE;\n";
      if (moved != 0) body_ << "  v8_sp = entry_sp + " << moved << ";\n";
      body_ << "  MUSTTAIL return v8_" << Builtins::name(callee) << "(";
      for (size_t i = 0; i < op.arguments().size(); ++i) {
        if (!IsStackInput(d, i + 1)) body_ << V(op.arguments()[i]) << ", ";
      }
      body_ << "0);\n";
      return;
    }
    bool same_type =
        ReturnType(d) == ReturnType(descriptor_) &&
        ParameterTypes(d, d->IsJSFunctionCall()) ==
            ParameterTypes(descriptor_, js_linkage_, builtin_);
    body_ << "  LEAVE;\n";
    if (moved != 0) body_ << "  v8_sp = entry_sp + " << moved << ";\n";
    body_ << "  " << (same_type ? "MUSTTAIL " : "") << "return "
          << CallExpression(op.callee(), op.arguments(), d) << ";\n";
  }

  void EmitOperation(const Block& block, const Operation& op,
                     const Operation* next, const std::vector<int>& spills) {
    auto in = [&](int i) { return V(op.input(i)); };
    switch (op.opcode) {
      case Opcode::kPhi:
      case Opcode::kMakeTuple:
      case Opcode::kFrameState:
      case Opcode::kRetain:
      case Opcode::kComment:
      case Opcode::kStaticAssert:
      case Opcode::kDead:
      case Opcode::kPause:
        return;
      case Opcode::kConstant:
        return EmitConstant(op.Cast<ConstantOp>());
      case Opcode::kLoadRootRegister:
        uses_root_ = true;
        return Set(op, "root");
      case Opcode::kParameter: {
        const ParameterOp& p = op.Cast<ParameterOp>();
        size_t input = p.parameter_index + 1;
        if (IsStackInput(descriptor_, input)) {
          return Set(op, "M(u32, entry_sp + " +
                             std::to_string(4 * StackSlot(descriptor_, input)) +
                             ")");
        }
        return Set(op, "p" + std::to_string(input));
      }
      case Opcode::kProjection: {
        const ProjectionOp& p = op.Cast<ProjectionOp>();
        return Set(op, V(p.input(), p.index));
      }
      case Opcode::kTaggedBitcast:
        return Set(op, in(0));
      case Opcode::kWordBinop: {
        const WordBinopOp& b = op.Cast<WordBinopOp>();
        using K = WordBinopOp::Kind;
        const char* o = nullptr;
        auto set_word32 = [&](const std::string& value) {
          CHECK_EQ(b.rep, WordRepresentation::Word32());
          return Set(op, value);
        };
        switch (b.kind) {
          case K::kAdd: o = "+"; break;
          case K::kMul: o = "*"; break;
          case K::kSub: o = "-"; break;
          case K::kBitwiseAnd: o = "&"; break;
          case K::kBitwiseOr: o = "|"; break;
          case K::kBitwiseXor: o = "^"; break;
          case K::kSignedMulOverflownBits:
            return set_word32("(u32)(((i64)(i32)" + in(0) + " * (i32)" + in(1) +
                              ") >> 32)");
          case K::kUnsignedMulOverflownBits:
            return set_word32("(u32)(((u64)" + in(0) + " * " + in(1) +
                              ") >> 32)");
          case K::kSignedDiv:
            return set_word32("v8_sdiv(" + in(0) + ", " + in(1) + ")");
          case K::kUnsignedDiv:
            return set_word32("v8_udiv(" + in(0) + ", " + in(1) + ")");
          case K::kSignedMod:
            return set_word32("v8_smod(" + in(0) + ", " + in(1) + ")");
          case K::kUnsignedMod:
            return set_word32("v8_umod(" + in(0) + ", " + in(1) + ")");
        }
        return Set(op, in(0) + " " + o + " " + in(1));
      }
      case Opcode::kShift: {
        const ShiftOp& s = op.Cast<ShiftOp>();
        bool wide = s.rep == WordRepresentation::Word64();
        std::string count = "(" + in(1) + (wide ? " & 63)" : " & 31)");
        std::string rotate =
            wide ? "64(" + in(0) + ", " + count + ")"
                 : "32(" + in(0) + ", " + count + ")";
        switch (s.kind) {
          case ShiftOp::Kind::kShiftRightArithmeticShiftOutZeros:
          case ShiftOp::Kind::kShiftRightArithmetic:
            return Set(op, (wide ? "(u64)((i64)" : "(u32)((i32)") + in(0) +
                               " >> " + count + ")");
          case ShiftOp::Kind::kShiftRightLogical:
            return Set(op, in(0) + " >> " + count);
          case ShiftOp::Kind::kShiftLeft:
            return Set(op, in(0) + " << " + count);
          case ShiftOp::Kind::kRotateRight:
            return Set(op, "__builtin_rotateright" + rotate);
          case ShiftOp::Kind::kRotateLeft:
            return Set(op, "__builtin_rotateleft" + rotate);
        }
        UNREACHABLE();
      }
      case Opcode::kWordUnary: {
        const WordUnaryOp& u = op.Cast<WordUnaryOp>();
        CHECK_EQ(u.rep, WordRepresentation::Word32());
        switch (u.kind) {
          case WordUnaryOp::Kind::kReverseBytes:
            return Set(op, "__builtin_bswap32(" + in(0) + ")");
          case WordUnaryOp::Kind::kCountLeadingZeros:
            return Set(op, "v8_clz(" + in(0) + ")");
          case WordUnaryOp::Kind::kCountTrailingZeros:
            return Set(op, "v8_ctz(" + in(0) + ")");
          case WordUnaryOp::Kind::kPopCount:
            return Set(op, "__builtin_popcount(" + in(0) + ")");
          case WordUnaryOp::Kind::kSignExtend8:
            return Set(op, "(u32)(i32)(i8)" + in(0));
          case WordUnaryOp::Kind::kSignExtend16:
            return Set(op, "(u32)(i32)(i16)" + in(0));
        }
        UNREACHABLE();
      }
      case Opcode::kOverflowCheckedBinop: {
        const OverflowCheckedBinopOp& b = op.Cast<OverflowCheckedBinopOp>();
        CHECK_EQ(b.rep, WordRepresentation::Word32());
        const char* f =
            b.kind == OverflowCheckedBinopOp::Kind::kSignedAdd   ? "add"
            : b.kind == OverflowCheckedBinopOp::Kind::kSignedSub ? "sub"
                                                                 : "mul";
        OpIndex self = graph_.Index(op);
        body_ << "  " << V(self, 1) << " = __builtin_" << f << "_overflow((i32)"
              << in(0) << ", (i32)" << in(1) << ", (i32*)&" << V(self, 0)
              << ");\n";
        return;
      }
      case Opcode::kOverflowCheckedUnary: {
        OpIndex self = graph_.Index(op);
        body_ << "  " << V(self, 1) << " = " << in(0) << " == 0x80000000u; "
              << V(self, 0) << " = (i32)" << in(0) << " < 0 ? 0u - " << in(0)
              << " : " << in(0) << ";\n";
        return;
      }
      case Opcode::kWord32PairBinop: {
        const Word32PairBinopOp& b = op.Cast<Word32PairBinopOp>();
        using K = Word32PairBinopOp::Kind;
        std::string l = "V8_PAIR(" + in(0) + ", " + in(1) + ")";
        std::string r = "V8_PAIR(" + in(2) + ", " + in(3) + ")";
        std::string count = "(" + in(2) + " & 63)";
        std::string value;
        switch (b.kind) {
          case K::kAdd: value = l + " + " + r; break;
          case K::kSub: value = l + " - " + r; break;
          case K::kMul: value = l + " * " + r; break;
          case K::kShiftLeft: value = l + " << " + count; break;
          case K::kShiftRightArithmetic:
            value = "(u64)((i64)" + l + " >> " + count + ")";
            break;
          case K::kShiftRightLogical: value = l + " >> " + count; break;
        }
        return SetPair(op, value);
      }
      case Opcode::kComparison: {
        const ComparisonOp& c = op.Cast<ComparisonOp>();
        bool is_float = c.rep == RegisterRepresentation::Float32() ||
                        c.rep == RegisterRepresentation::Float64();
        switch (c.kind) {
          case ComparisonOp::Kind::kEqual:
            return Set(op, in(0) + " == " + in(1));
          case ComparisonOp::Kind::kUnsignedLessThan:
            return Set(op, in(0) + " < " + in(1));
          case ComparisonOp::Kind::kUnsignedLessThanOrEqual:
            return Set(op, in(0) + " <= " + in(1));
          case ComparisonOp::Kind::kSignedLessThan:
          case ComparisonOp::Kind::kSignedLessThanOrEqual: {
            const char* o =
                c.kind == ComparisonOp::Kind::kSignedLessThan ? " < " : " <= ";
            if (is_float) return Set(op, in(0) + o + in(1));
            const char* t =
                c.rep == RegisterRepresentation::Word64() ? "(i64)" : "(i32)";
            return Set(op, t + in(0) + o + t + in(1));
          }
        }
        UNREACHABLE();
      }
      case Opcode::kFloatBinop: {
        const FloatBinopOp& b = op.Cast<FloatBinopOp>();
        using K = FloatBinopOp::Kind;
        const char* t =
            b.rep == FloatRepresentation::Float32() ? "v8_f32_" : "v8_f64_";
        switch (b.kind) {
          case K::kAdd: return Set(op, in(0) + " + " + in(1));
          case K::kSub: return Set(op, in(0) + " - " + in(1));
          case K::kMul: return Set(op, in(0) + " * " + in(1));
          case K::kDiv: return Set(op, in(0) + " / " + in(1));
          case K::kMin: return Set(op, t + ("min(" + in(0) + ", " + in(1) + ")"));
          case K::kMax: return Set(op, t + ("max(" + in(0) + ", " + in(1) + ")"));
          case K::kMod: return Set(op, t + ("mod(" + in(0) + ", " + in(1) + ")"));
          case K::kPower:
            return Set(op, t + ("pow(" + in(0) + ", " + in(1) + ")"));
          case K::kAtan2:
            return Set(op, t + ("atan2(" + in(0) + ", " + in(1) + ")"));
        }
        UNREACHABLE();
      }
      case Opcode::kFloatUnary: {
        const FloatUnaryOp& u = op.Cast<FloatUnaryOp>();
        const char* t =
            u.rep == FloatRepresentation::Float32() ? "v8_f32_" : "v8_f64_";
        std::ostringstream kind;
        kind << u.kind;
        return Set(op, t + kind.str() + "(" + in(0) + ")");
      }
      case Opcode::kChange: {
        const ChangeOp& c = op.Cast<ChangeOp>();
        const char* to = CType(c.to);
        using K = ChangeOp::Kind;
        switch (c.kind) {
          case K::kFloatConversion:
          case K::kUnsignedToFloat:
          case K::kZeroExtend:
          case K::kTruncate:
          case K::kExtractLowHalf:
            if (c.from == RegisterRepresentation::Float64() &&
                c.kind == K::kExtractLowHalf) {
              return Set(op, "(u32)v8_f64_bits(" + in(0) + ")");
            }
            return Set(op, std::string("(") + to + ")" + in(0));
          case K::kExtractHighHalf:
            return Set(op, "(u32)(v8_f64_bits(" + in(0) + ") >> 32)");
          case K::kSignedToFloat:
            return Set(op, std::string("(") + to + ")(i32)" + in(0));
          case K::kSignExtend:
            return Set(op, "(u64)(i64)(i32)" + in(0));
          case K::kSignedFloatTruncateOverflowToMin:
          case K::kUnsignedFloatTruncateOverflowToMin: {
            bool is_signed = c.kind == K::kSignedFloatTruncateOverflowToMin;
            std::string result =
                (is_signed ? "v8_truncate_i32(" : "v8_truncate_u32(") + in(0) +
                ")";
            // These saturate, and one more than the largest integer is the
            // smallest. The other assumptions rule out an overflow.
            if (c.assumption == ChangeOp::Assumption::kNoAssumption) {
              result += " + (" + in(0) +
                        (is_signed ? " >= 0x1p31)" : " >= 0x1p32)");
            }
            return Set(op, result);
          }
          case K::kJSFloatTruncate:
            return Set(op, "v8_js_truncate(" + in(0) + ")");
          case K::kBitcast:
            if (c.from == RegisterRepresentation::Float32()) {
              return Set(op, "v8_f32_bits(" + in(0) + ")");
            }
            if (c.to == RegisterRepresentation::Float32()) {
              return Set(op, "v8_bits_f32(" + in(0) + ")");
            }
            if (c.from == RegisterRepresentation::Float64()) {
              return Set(op, "v8_f64_bits(" + in(0) + ")");
            }
            if (c.to == RegisterRepresentation::Float64()) {
              return Set(op, "v8_bits_f64(" + in(0) + ")");
            }
            return Set(op, in(0));
          default:
            break;
        }
        break;
      }
      case Opcode::kTryChange: {
        const TryChangeOp& c = op.Cast<TryChangeOp>();
        CHECK_EQ(c.to, WordRepresentation::Word32());
        OpIndex self = graph_.Index(op);
        bool is_signed =
            c.kind == TryChangeOp::Kind::kSignedFloatTruncateOverflowUndefined;
        body_ << "  " << V(self, 1) << " = "
              << (is_signed ? "v8_fits_i32(" : "v8_fits_u32(") << in(0)
              << "); " << V(self, 0) << " = "
              << (is_signed ? "v8_truncate_i32(" : "v8_truncate_u32(") << in(0)
              << ");\n";
        return;
      }
      case Opcode::kBitcastWord32PairToFloat64:
        return Set(op, "v8_bits_f64(V8_PAIR(" + in(1) + ", " + in(0) + "))");
      case Opcode::kSelect:
        return Set(op, in(0) + " ? " + in(1) + " : " + in(2));
      case Opcode::kLoad: {
        const LoadOp& l = op.Cast<LoadOp>();
        const char* type = CType(l.loaded_rep);
        std::string a = Address(l.base(), l.index(), l.element_size_log2,
                                l.offset, l.kind.tagged_base);
        const char* macro = l.kind.is_atomic ? "ATOMIC_LOAD" : "M";
        std::string value =
            std::string(macro) + "(" + type + ", " + a + ")";
        return Set(op, std::string("(") + CType(l.result_rep) + ")" + value);
      }
      case Opcode::kStore: {
        const StoreOp& s = op.Cast<StoreOp>();
        const char* type = CType(s.stored_rep);
        std::string a = Address(s.base(), s.index(), s.element_size_log2,
                                s.offset, s.kind.tagged_base);
        body_ << "  " << (s.kind.is_atomic ? "ATOMIC_STORE(" : "STORE(") << type
              << ", " << a << ", " << V(s.value()) << ");\n";
        // The base of a store with a barrier is the tagged object, even if its
        // offset is raw.
        std::string object = V(s.base());
        if (s.write_barrier == WriteBarrierKind::kEphemeronKeyWriteBarrier) {
          body_ << "  v8_ephemeron_barrier(" << object << ", " << a << ", "
                << V(s.value()) << ");\n";
        } else if (s.write_barrier != WriteBarrierKind::kNoWriteBarrier) {
          body_ << "  v8_barrier(" << object << ", " << a << ", "
                << V(s.value()) << ");\n";
        }
        return;
      }
      case Opcode::kAtomicRMW: {
        const AtomicRMWOp& r = op.Cast<AtomicRMWOp>();
        using B = AtomicRMWOp::BinOp;
        const char* type = CType(r.memory_rep);
        std::string a = V(r.base()) + " + " + V(r.index());
        if (r.base_rep == RegisterRepresentation::Tagged()) a += " - 1";
        if (r.bin_op == B::kCompareExchange) {
          return Set(op, std::string("v8_cas<") + type + ">(" + a + ", " +
                             V(r.expected().value()) + ", " + V(r.value()) +
                             ")");
        }
        const char* f = r.bin_op == B::kAdd   ? "fetch_add"
                        : r.bin_op == B::kSub ? "fetch_sub"
                        : r.bin_op == B::kAnd ? "fetch_and"
                        : r.bin_op == B::kOr  ? "fetch_or"
                        : r.bin_op == B::kXor ? "fetch_xor"
                                              : "exchange_n";
        return Set(op, std::string("(u32)__atomic_") + f + "((" + type + "*)(" +
                           a + "), (" + type + ")" + V(r.value()) +
                           ", __ATOMIC_SEQ_CST)");
      }
      case Opcode::kAtomicWord32Pair: {
        const AtomicWord32PairOp& r = op.Cast<AtomicWord32PairOp>();
        using K = AtomicWord32PairOp::Kind;
        std::string a = V(r.base());
        if (r.index().valid()) a += " + " + V(r.index().value());
        a = "(u64*)(" + a + " + (" + std::to_string(r.offset) + "))";
        std::string value;
        if (r.kind != K::kLoad) {
          value = "V8_PAIR(" + V(r.value_low().value()) + ", " +
                  V(r.value_high().value()) + ")";
        }
        switch (r.kind) {
          case K::kLoad:
            return SetPair(op, "__atomic_load_n(" + a + ", __ATOMIC_SEQ_CST)");
          case K::kStore:
            body_ << "  __atomic_store_n(" << a << ", " << value
                  << ", __ATOMIC_SEQ_CST);\n";
            return;
          case K::kCompareExchange:
            return SetPair(op, "v8_cas64((u32)" + a + ", V8_PAIR(" +
                                   V(r.expected_low().value()) + ", " +
                                   V(r.expected_high().value()) + "), " +
                                   value + ")");
          default: {
            const char* f = r.kind == K::kAdd   ? "fetch_add"
                            : r.kind == K::kSub ? "fetch_sub"
                            : r.kind == K::kAnd ? "fetch_and"
                            : r.kind == K::kOr  ? "fetch_or"
                            : r.kind == K::kXor ? "fetch_xor"
                                                : "exchange_n";
            return SetPair(op, std::string("__atomic_") + f + "(" + a + ", " +
                                   value + ", __ATOMIC_SEQ_CST)");
          }
        }
      }
      case Opcode::kMemoryBarrier:
        body_ << "  __atomic_thread_fence(__ATOMIC_SEQ_CST);\n";
        return;
      case Opcode::kStackPointerGreaterThan:
        return Set(op, "entry_sp > " + in(0) + " && v8_native_stack_left()");
      case Opcode::kStackSlot: {
        const StackSlotOp& s = op.Cast<StackSlotOp>();
        CHECK(!s.is_tagged);
        needs_frame_ = true;
        int fixed = js_linkage_ ? 16 : 8;
        // Slots share the 8-byte alignment of doubles.
        raw_slots_ = RoundUp(raw_slots_ + s.size, 8);
        return Set(op, "(fp - " + std::to_string(fixed + raw_slots_) + ") & ~7u");
      }
      case Opcode::kFrameConstant: {
        switch (op.Cast<FrameConstantOp>().kind) {
          case FrameConstantOp::Kind::kStackCheckOffset:
            return Set(op, "0u");
          case FrameConstantOp::Kind::kFramePointer:
            needs_frame_ = true;
            return Set(op, "fp");
          case FrameConstantOp::Kind::kParentFramePointer:
            return Set(op, "parent_fp");
        }
        UNREACHABLE();
      }
      case Opcode::kCall:
        return EmitCall(block, op.Cast<CallOp>(), next, spills);
      case Opcode::kDidntThrow: {
        OpIndex call = op.Cast<DidntThrowOp>().throwing_operation();
        OpIndex self = graph_.Index(op);
        for (int i = 0; i < static_cast<int>(Outputs(op).size()); ++i) {
          body_ << "  " << V(self, i) << " = " << V(call, i) << ";\n";
        }
        return;
      }
      case Opcode::kCatchBlockBegin:
        has_catch_ = true;
        return Set(op, "exception");
      case Opcode::kCheckException:
        return EmitGoto(block, *op.Cast<CheckExceptionOp>().didnt_throw_block);
      case Opcode::kGoto:
        return EmitGoto(block, *op.Cast<GotoOp>().destination);
      case Opcode::kBranch: {
        const BranchOp& b = op.Cast<BranchOp>();
        const char* hint = b.hint == BranchHint::kTrue    ? "LIKELY("
                           : b.hint == BranchHint::kFalse ? "UNLIKELY("
                                                          : "(";
        body_ << "  if (" << hint << in(0) << "))\n";
        EmitGoto(block, *b.if_true);
        EmitGoto(block, *b.if_false);
        return;
      }
      case Opcode::kSwitch: {
        const SwitchOp& s = op.Cast<SwitchOp>();
        body_ << "  switch ((i32)" << in(0) << ") {\n";
        for (const SwitchOp::Case& c : s.cases) {
          body_ << "  case " << c.value << ":\n";
          EmitGoto(block, *c.destination);
        }
        body_ << "  default:\n";
        EmitGoto(block, *s.default_case);
        body_ << "  }\n";
        return;
      }
      case Opcode::kReturn: {
        // Callers restore the stack pointer, so the pop count is unused.
        const ReturnOp& r = op.Cast<ReturnOp>();
        body_ << "  LEAVE;\n  return";
        if (r.return_values().size() == 1) {
          body_ << " " << V(r.return_values()[0]);
        } else if (r.return_values().size() == 2) {
          body_ << " V8_PAIR(" << V(r.return_values()[0]) << ", "
                << V(r.return_values()[1]) << ")";
        }
        body_ << ";\n";
        return;
      }
      case Opcode::kTailCall:
        return EmitTailCall(op.Cast<TailCallOp>());
      case Opcode::kUnreachable:
      case Opcode::kDebugBreak:
      case Opcode::kAbortCSADcheck:
        body_ << "  v8_unreachable(\"" << Builtins::name(builtin_) << "\");\n";
        return;
      default:
        break;
    }
    Unsupported(op.ToString());
  }

  // Building the snapshot carries on, so that one run lists everything.
  void Unsupported(const std::string& what) {
    PrintF(stderr, "cpp-emitter: %s in %s\n", what.c_str(),
           Builtins::name(builtin_));
    body_ << "  v8_unreachable(\"" << Builtins::name(builtin_) << "\");\n";
  }

  void SetPair(const Operation& op, const std::string& value) {
    OpIndex self = graph_.Index(op);
    body_ << "  { u64 r = " << value << "; " << V(self, 0) << " = (u32)r; "
          << V(self, 1) << " = (u32)(r >> 32); }\n";
  }

 public:
  bool needs_frame() const { return needs_frame_; }

 private:
  Isolate* isolate_;
  const Graph& graph_;
  const CallDescriptor* descriptor_;
  Builtin builtin_;
  bool js_linkage_;
  bool needs_frame_ = false;
  bool uses_root_ = false;
  bool has_catch_ = false;
  int raw_slots_ = 0;
  std::vector<Variable> variables_;
  std::map<uint32_t, int> first_variable_;
  std::vector<std::vector<bool>> live_in_;
  std::ostringstream body_;
};

}  // namespace

bool EmitsCppBuiltins() {
  return v8_flags.cpp_builtins_src != nullptr;
}

void EmitCppBuiltin(PipelineData* data, const CallDescriptor* descriptor) {
  Builtin builtin = data->info()->builtin();
  if (!Builtins::IsBuiltinId(builtin) || descriptor->ReturnCount() > 2) return;
  CppEmitter emitter(data, descriptor, builtin);
  std::string code = emitter.Emit();
  std::string leave = emitter.needs_frame() ? "#define LEAVE (v8_sp = entry_sp, v8_fp = parent_fp)\n"
                                            : "#define LEAVE (void)0\n";
  base::MutexGuard guard(&output_mutex);
  Output()[builtin] = leave + code + "#undef LEAVE\n\n";
}

void WriteCppBuiltins(Isolate* isolate) {
  if (!EmitsCppBuiltins()) return;
  std::string dir = v8_flags.cpp_builtins_src.value();
  Zone zone(isolate->allocator(), "cpp-builtins");
  std::ofstream h(dir + "/builtins-gen.h"), table(dir + "/builtins-table.cc");
  h << "// Generated by mksnapshot.\n#pragma once\n"
    << "#define V8_CODE_INSTRUCTION_START " << Code::kInstructionStartOffset
    << "\n#include \"src/builtins/cpp/prelude.h\"\n";
  table << "#include \"builtins-gen.h\"\n"
        << "extern \"C\" const void* const v8_cpp_builtins[] = {\n";
  constexpr int kShards = 64;
  std::vector<std::ofstream> shards;
  for (int i = 0; i < kShards; ++i) {
    shards.emplace_back(dir + "/builtins-" + std::to_string(i) + ".cc");
    shards[i] << "#include \"builtins-gen.h\"\n\n";
  }
  std::ofstream missing(dir + "/hand-written.txt");
  std::vector<size_t> sizes(kShards);
  for (Builtin b = Builtins::kFirst; b <= Builtins::kLast; ++b) {
    CallInterfaceDescriptor i = Builtins::CallInterfaceDescriptorFor(b);
    const char* name = Builtins::name(b);
    CallDescriptor* d;
    bool js = Builtins::HasJSLinkage(b);
    if (js) {
      d = Linkage::GetJSCallDescriptor(&zone, false, 1,
                                       CallDescriptor::kNoFlags);
    } else {
      d = Linkage::GetStubCallDescriptor(&zone, i, i.GetStackParameterCount(),
                                         CallDescriptor::kNoFlags,
                                         Operator::kNoProperties);
    }
    std::string type = ReturnType(d);
    // The descriptors of these are only placeholders: see prelude.h.
    bool declared =
        i == CEntryDummyDescriptor{} || i == RegExpTrampolineDescriptor{} ||
        b == Builtin::kJSEntry || b == Builtin::kJSConstructEntry ||
        b == Builtin::kJSEntryTrampoline ||
        b == Builtin::kJSConstructEntryTrampoline;
    if (!declared) {
      h << type << " Builtins_" << name << "(" << ParameterTypes(d, js, b)
        << ");\n";
    }
    table << "  (const void*)&Builtins_" << name << ",\n";
    auto it = Output().find(b);
    size_t shard = 0;
    for (size_t s = 1; s < kShards; ++s) {
      if (sizes[s] < sizes[shard]) shard = s;
    }
    if (it != Output().end()) {
      shards[shard] << it->second;
      sizes[shard] += it->second.size();
    } else if (Builtins::IsCpp(b)) {
      shards[shard] << "V8_CPP_ADAPTOR(" << name << ", Builtins_"
                    << Builtins::name(Builtins::AdaptorWithBuiltinExitFrame(
                           Builtins::GetFormalParameterCount(b)))
                    << ")\n\n";
    } else {
      missing << type << " Builtins_" << name << "(" << ParameterTypes(d, js, b)
              << ")\n";
      // hand-written.cc replaces the ones that jitless V8 needs.
      if (!declared) {
        shards[shard] << "__attribute__((weak)) " << type << " Builtins_"
                      << name << "(" << ParameterTypes(d, js, b)
                      << ") {\n  v8_unreachable(\"" << name << "\");\n}\n\n";
      }
    }
  }
  h << "constexpr int v8_builtin_count = " << Builtins::kBuiltinCount << ";\n";
  table << "};\n";
}

}  // namespace v8::internal::compiler::turboshaft
