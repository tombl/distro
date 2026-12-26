// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "src/regexp/wasm/regexp-macro-assembler-wasm.h"

#include <string.h>

#include <algorithm>

#include "src/base/vector.h"
#include "src/codegen/external-reference.h"
#include "src/codegen/wasm-chunk.h"
#include "src/execution/isolate.h"
#include "src/execution/stack-guard.h"
#include "src/heap/factory.h"
#include "src/objects/code-inl.h"
#include "src/objects/fixed-array-inl.h"
#include "src/regexp/regexp-stack.h"
#include "src/wasm/wasm-module-builder.h"

#if V8_HOST_ARCH_WASM32

namespace v8 {
namespace internal {

using namespace wasm;  // NOLINT(build/namespaces)

/*
 * The generated function keeps everything that the machine code versions keep
 * in registers and in their stack frame in wasm locals, regexp registers
 * included. The backtrack stack is the isolate's RegExpStack.
 *
 * Wasm has neither gotos nor code addresses. So the code is recorded as basic
 * blocks, and at the end Layout nests them. What goes on the backtrack stack in
 * place of a code address is a number: the index of the block in targets_. A
 * br_table in a loop around the whole function goes on from the block that
 * kTarget names.
 *
 * The code refers to no heap objects. Only CheckInterrupts() can move the
 * subject, and it returns where the subject is then.
 */

namespace {

// More would mostly cost time in the engine's compiler.
constexpr int kMaxRegisters = 2000;

// Optimizing a larger function takes the engine seconds and up to gigabytes of
// memory. Ordinary Unicode properties stay below 100 KB; /\p{RGI_Emoji}/v has
// 500 KB and is no faster compiled.
constexpr uint32_t kMaxFunctionSize = 256 * KB;

// Called from generated code when an interrupt is pending. Returns the subject,
// which may have moved, and the end of its characters in the upper half, or 0
// and the result to end with.
uint64_t HandleInterrupts(Isolate* isolate, int start_index, int call_origin,
                          Address subject, uint32_t byte_length,
                          const uint8_t* input_end) {
  const uint8_t* input_start = input_end - byte_length;
  int result = NativeRegExpMacroAssembler::CheckStackGuardState(
      isolate, start_index, static_cast<RegExp::CallOrigin>(call_origin),
      /*return_address=*/nullptr, Tagged<InstructionStream>(), &subject,
      &input_start, &input_end, 0);
  if (result != 0) return uint64_t{static_cast<uint32_t>(result)} << 32;
  return uint64_t{reinterpret_cast<Address>(input_end)} << 32 | subject;
}

// Called from generated code. Returns the new stack pointer, or 0.
Address GrowBacktrackStack(Isolate* isolate, Address stack_pointer) {
  *reinterpret_cast<Address*>(
      ExternalReference::address_of_regexp_stack_stack_pointer(isolate)
          .address()) = stack_pointer;
  return NativeRegExpMacroAssembler::GrowStack(isolate);
}

// Called from generated code, like the CaseInsensitiveCompare functions.
int CompareBytes(Address a, Address b, size_t byte_length, Isolate*) {
  return memcmp(reinterpret_cast<void*>(a), reinterpret_cast<void*>(b),
                byte_length) == 0;
}
int CompareLatin1IgnoreCase(Address a, Address b, size_t byte_length,
                            Isolate*) {
  const uint8_t* x = reinterpret_cast<uint8_t*>(a);
  const uint8_t* y = reinterpret_cast<uint8_t*>(b);
  for (size_t i = 0; i < byte_length; ++i) {
    if (x[i] == y[i]) continue;
    int lower = x[i] | 0x20;
    if (lower != (y[i] | 0x20)) return 0;
    bool is_letter = base::IsInRange(lower, 'a', 'z') ||
                     (base::IsInRange(lower, 224, 254) && lower != 247);
    if (!is_letter) return 0;
  }
  return 1;
}

template <typename T>
constexpr ValueType TypeOf() {
  return sizeof(T) == 8 ? kWasmI64 : kWasmI32;
}

const FunctionSig* CodeSignature(Zone* zone, int parameter_count) {
  FunctionSig::Builder builder(zone, 1, parameter_count);
  builder.AddReturn(kWasmI32);
  for (int i = 0; i < parameter_count; ++i) builder.AddParam(kWasmI32);
  return builder.Get();
}

}  // namespace

// Nests the blocks so that every branch goes to the end of an enclosing block
// or the start of an enclosing loop, following "Beyond Relooper" (Ramsey, ICFP
// 2022): a block that several others branch to is placed behind the code of its
// immediate dominator.
//
// The dispatcher is a node too, the root, with edges to all targets. A jump
// into the middle of a loop, which can't be nested, makes its destination
// another target.
class RegExpMacroAssemblerWasm::Layout {
 public:
  explicit Layout(RegExpMacroAssemblerWasm* masm)
      : masm_(masm),
        out_(masm->out_),
        blocks_(masm->blocks_),
        root_(static_cast<int>(blocks_.size())),
        recorded_(base::OwnedCopyOf(out_->code())) {}

  void Run() {
    do {
      Order();
      FindDominators();
    } while (AddTargets());
    FindChildren();
    out_->DeleteCodeAfter(0);
    Emit();
  }

 private:
  struct Node {
    int order = -1;  // In reverse postorder. Negative if it can't be reached.
    int dominator = -1;
    int forward_edges = 0;
    bool is_loop = false;
    int label = -1;  // The index of its block in labels_ while that is open.
    int loop_label = -1;  // The same for its loop.
    std::vector<int> children;
  };

  template <typename F>
  void ForEachSuccessor(int node, F f) {
    if (node == root_) {
      for (int target : masm_->targets_) f(target);
      return;
    }
    const Block& block = blocks_[node];
    CHECK(block.is_bound);
    for (size_t i = block.first_branch; i < block.last_branch; ++i) {
      if (masm_->branches_[i].to != kDispatch) f(masm_->branches_[i].to);
    }
  }

  void Order() {
    nodes_.assign(root_ + 1, {});
    order_.clear();
    struct Entry {
      int node;
      std::vector<int> successors;
    };
    std::vector<Entry> stack;
    std::vector<bool> visited(root_ + 1);
    auto visit = [&](int node) {
      if (visited[node]) return;
      visited[node] = true;
      stack.push_back({node, {}});
      ForEachSuccessor(node,
                       [&](int s) { stack.back().successors.push_back(s); });
    };
    visit(root_);
    while (!stack.empty()) {
      std::vector<int>& successors = stack.back().successors;
      if (successors.empty()) {
        order_.push_back(stack.back().node);
        stack.pop_back();
      } else {
        int next = successors.back();
        successors.pop_back();
        visit(next);
      }
    }
    std::reverse(order_.begin(), order_.end());
    for (size_t i = 0; i < order_.size(); ++i) {
      nodes_[order_[i]].order = static_cast<int>(i);
    }
  }

  bool IsBackward(int from, int to) const {
    return nodes_[to].order <= nodes_[from].order;
  }

  // As in "A Simple, Fast Dominance Algorithm" (Cooper, Harvey, Kennedy).
  void FindDominators() {
    std::vector<std::vector<int>> predecessors(root_ + 1);
    for (int node : order_) {
      ForEachSuccessor(node, [&](int s) { predecessors[s].push_back(node); });
    }
    nodes_[root_].dominator = root_;
    for (bool changed = true; changed;) {
      changed = false;
      for (int node : order_) {
        if (node == root_) continue;
        int dominator = -1;
        for (int p : predecessors[node]) {
          if (nodes_[p].dominator < 0) continue;
          if (dominator < 0) {
            dominator = p;
            continue;
          }
          while (p != dominator) {
            while (nodes_[p].order > nodes_[dominator].order) {
              p = nodes_[p].dominator;
            }
            while (nodes_[dominator].order > nodes_[p].order) {
              dominator = nodes_[dominator].dominator;
            }
          }
        }
        if (nodes_[node].dominator != dominator) {
          nodes_[node].dominator = dominator;
          changed = true;
        }
      }
    }
  }

  bool Dominates(int node, int other) const {
    while (nodes_[other].order > nodes_[node].order) {
      other = nodes_[other].dominator;
    }
    return node == other;
  }

  bool AddTargets() {
    size_t count = masm_->targets_.size();
    for (int node : order_) {
      if (node == root_) continue;
      ForEachSuccessor(node, [&](int s) {
        if (IsBackward(node, s) && !Dominates(s, node)) masm_->AddTarget(s);
      });
    }
    return masm_->targets_.size() != count;
  }

  void FindChildren() {
    for (int node : order_) {
      if (node != root_)
        nodes_[nodes_[node].dominator].children.push_back(node);
      ForEachSuccessor(node, [&](int s) {
        if (!IsBackward(node, s)) {
          ++nodes_[s].forward_edges;
        } else if (Dominates(s, node)) {
          nodes_[s].is_loop = true;
        }
      });
    }
  }

  // The block that {node} always ends with a jump to, if nothing else does.
  int InlineSuccessor(int node) const {
    if (node == root_) return -1;
    const Block& block = blocks_[node];
    if (block.first_branch == block.last_branch) return -1;
    const Branch& last = masm_->branches_[block.last_branch - 1];
    if (last.is_conditional || last.nesting != 0 || last.to == kDispatch ||
        IsBackward(node, last.to) || nodes_[last.to].forward_edges != 1) {
      return -1;
    }
    return last.to;
  }

  void Open(WasmOpcode op) {
    out_->EmitWithU8(op, kVoidCode);
    ++labels_;
  }
  void Close() {
    out_->Emit(kExprEnd);
    --labels_;
  }
  void EmitBr(WasmOpcode op, int label, int nesting) {
    out_->EmitWithU32V(op, labels_ - 1 - label + nesting);
  }

  void Emit() {
    // What is left to do, the next last. A negative number closes a label.
    std::vector<int> work = {root_};
    nodes_[root_].is_loop = true;
    while (!work.empty()) {
      int id = work.back();
      work.pop_back();
      if (id < 0) {
        Close();
        continue;
      }
      Node& node = nodes_[id];
      if (node.is_loop) {
        node.loop_label = labels_;
        Open(kExprLoop);
        work.push_back(-1);
      }
      int inlined = InlineSuccessor(id);
      // They are in reverse postorder, and the last one's label is outermost.
      for (size_t i = node.children.size(); i-- > 0;) {
        int child = node.children[i];
        if (child == inlined) continue;
        nodes_[child].label = labels_;
        Open(kExprBlock);
        work.push_back(child);
        work.push_back(-1);
      }
      if (id == root_) {
        EmitDispatch();
      } else {
        EmitCode(id);
      }
      if (inlined >= 0) work.push_back(inlined);
    }
    out_->Emit(kExprUnreachable);
    out_->Emit(kExprEnd);
  }

  void EmitDispatch() {
    const std::vector<int>& targets = masm_->targets_;
    out_->EmitGetLocal(kTarget);
    out_->EmitWithU32V(kExprBrTable, static_cast<uint32_t>(targets.size() - 1));
    for (int target : targets) {
      out_->EmitU32V(labels_ - 1 - nodes_[target].label);
    }
  }

  void EmitCode(int id) {
    const Block& block = blocks_[id];
    size_t position = block.start;
    auto copy_to = [&](size_t end) {
      out_->EmitCode(recorded_.begin() + position,
                     static_cast<uint32_t>(end - position));
      position = end;
    };
    int inlined = InlineSuccessor(id);
    for (size_t i = block.first_branch; i < block.last_branch; ++i) {
      const Branch& branch = masm_->branches_[i];
      copy_to(branch.position);
      if (branch.to == kDispatch) {
        EmitBr(kExprBr, nodes_[root_].loop_label, branch.nesting);
        continue;
      }
      if (branch.to == inlined) continue;
      WasmOpcode op = branch.is_conditional ? kExprBrIf : kExprBr;
      const Node& to = nodes_[branch.to];
      if (!IsBackward(id, branch.to)) {
        EmitBr(op, to.label, branch.nesting);
      } else if (Dominates(branch.to, id)) {
        EmitBr(op, to.loop_label, branch.nesting);
      } else {
        if (branch.is_conditional) out_->EmitWithU8(kExprIf, kVoidCode);
        out_->EmitI32Const(blocks_[branch.to].target);
        out_->EmitSetLocal(kTarget);
        EmitBr(kExprBr, nodes_[root_].loop_label,
               branch.nesting + branch.is_conditional);
        if (branch.is_conditional) out_->Emit(kExprEnd);
      }
    }
    copy_to(block.end);
  }

  RegExpMacroAssemblerWasm* const masm_;
  WasmFunctionBuilder* const out_;
  const std::vector<Block>& blocks_;
  const int root_;
  const base::OwnedVector<const uint8_t> recorded_;
  std::vector<Node> nodes_;
  std::vector<int> order_;
  int labels_ = 0;
};

RegExpMacroAssemblerWasm::RegExpMacroAssemblerWasm(Isolate* isolate, Zone* zone,
                                                   Mode mode,
                                                   int registers_to_save)
    : NativeRegExpMacroAssembler(isolate, zone, mode),
      module_(zone->New<WasmModuleBuilder>(zone)),
      out_(module_->AddFunction(CodeSignature(zone, kParameterCount))),
      num_registers_(registers_to_save),
      num_saved_registers_(registers_to_save) {
  DCHECK_EQ(0, registers_to_save % 2);
  // kTarget is 0 on entry.
  AddTarget(BlockOf(&entry_label_));
  Bind(&start_label_);
}

RegExpMacroAssemblerWasm::~RegExpMacroAssemblerWasm() {
  // Unuse labels in case we throw away the assembler without calling GetCode.
  for (Label* label :
       {&entry_label_, &restart_label_, &start_label_, &success_label_,
        &backtrack_label_, &exit_label_, &return_label_}) {
    label->Unuse();
  }
}

// --- Instructions ------------------------------------------------------------

void RegExpMacroAssemblerWasm::AddTo(uint32_t local, int by) {
  out_->EmitGetLocal(local);
  out_->EmitI32Const(by);
  out_->Emit(kExprI32Add);
  out_->EmitSetLocal(local);
}

void RegExpMacroAssemblerWasm::Load32(uint32_t offset) {
  out_->Emit(kExprI32LoadMem);
  out_->EmitU32V(2);
  out_->EmitU32V(offset);
}

void RegExpMacroAssemblerWasm::Store32(uint32_t offset) {
  out_->Emit(kExprI32StoreMem);
  out_->EmitU32V(2);
  out_->EmitU32V(offset);
}

void RegExpMacroAssemblerWasm::LoadAt(Address address) {
  out_->EmitI32Const(static_cast<int32_t>(address));
  Load32();
}

void RegExpMacroAssemblerWasm::If() {
  out_->EmitWithU8(kExprIf, kVoidCode);
  ++nesting_;
}

void RegExpMacroAssemblerWasm::End() {
  out_->Emit(kExprEnd);
  --nesting_;
}

template <typename R, typename... Args>
void RegExpMacroAssemblerWasm::Call(R (*function)(Args...)) {
  const FunctionSig* type =
      FunctionSig::Build(zone(), {TypeOf<R>()}, {TypeOf<Args>()...});
  out_->EmitI32Const(static_cast<int32_t>(reinterpret_cast<Address>(function)));
  out_->EmitWithU32V(kExprCallIndirect, module_->AddSignature(type, true));
  out_->EmitU32V(0);
}

// --- Control flow ------------------------------------------------------------

int RegExpMacroAssemblerWasm::NewBlock() {
  blocks_.emplace_back();
  return static_cast<int>(blocks_.size()) - 1;
}

int RegExpMacroAssemblerWasm::BlockOf(Label* label) {
  if (label->is_unused()) label->link_to(NewBlock());
  return label->pos();
}

void RegExpMacroAssemblerWasm::AddTarget(int block) {
  if (blocks_[block].target >= 0) return;
  blocks_[block].target = static_cast<int>(targets_.size());
  targets_.push_back(block);
}

void RegExpMacroAssemblerWasm::Bind(Label* label) {
  DCHECK(!label->is_bound());
  DCHECK_EQ(0, nesting_);
  int block = BlockOf(label);
  if (block_ >= 0) Jump(block);
  label->bind_to(block);
  blocks_[block].start = out_->GetPosition();
  blocks_[block].first_branch = branches_.size();
  blocks_[block].is_bound = true;
  block_ = block;
}

void RegExpMacroAssemblerWasm::Jump(int block) {
  if (block_ < 0) return;
  branches_.push_back({out_->GetPosition(), block, false, nesting_});
  if (nesting_ > 0) return;
  // What follows, up to the next label, can't be reached.
  blocks_[block_].end = out_->GetPosition();
  blocks_[block_].last_branch = branches_.size();
  block_ = -1;
}

void RegExpMacroAssemblerWasm::GoTo(Label* label) {
  Jump(BlockOf(label ? label : &backtrack_label_));
}

void RegExpMacroAssemblerWasm::BranchIf(Label* to) {
  int block = BlockOf(to ? to : &backtrack_label_);
  branches_.push_back({out_->GetPosition(), block, true, nesting_});
}

void RegExpMacroAssemblerWasm::BranchIfNot(Label* to) {
  out_->Emit(kExprI32Eqz);
  BranchIf(to);
}

// GetCode() writes the code that this shares.
void RegExpMacroAssemblerWasm::Backtrack() { GoTo(&backtrack_label_); }

void RegExpMacroAssemblerWasm::Fail() {
  if (!global()) {
    out_->EmitI32Const(FAILURE);
    out_->EmitSetLocal(kResult);
  }
  GoTo(&exit_label_);
}

bool RegExpMacroAssemblerWasm::Succeed() {
  GoTo(&success_label_);
  return global();
}

// --- Registers and the backtrack stack ---------------------------------------

uint32_t RegExpMacroAssemblerWasm::RegisterLocal(int reg) {
  num_registers_ = std::max(num_registers_, reg + 1);
  return kRegisterZero + reg;
}

void RegExpMacroAssemblerWasm::Compare(uint32_t local, int32_t constant,
                                       WasmOpcode op) {
  out_->EmitGetLocal(local);
  out_->EmitI32Const(constant);
  out_->Emit(op);
}

void RegExpMacroAssemblerWasm::AdvanceCurrentPosition(int by) {
  if (by != 0) AddTo(kPosition, by * char_size());
}

void RegExpMacroAssemblerWasm::AdvanceRegister(int reg, int by) {
  if (by != 0) AddTo(RegisterLocal(reg), by);
}

void RegExpMacroAssemblerWasm::SetRegister(int reg, int to) {
  out_->EmitI32Const(to);
  out_->EmitSetLocal(RegisterLocal(reg));
}

void RegExpMacroAssemblerWasm::ClearRegisters(int reg_from, int reg_to) {
  for (int reg = reg_from; reg <= reg_to; ++reg) {
    out_->EmitGetLocal(kStringStartMinusOne);
    out_->EmitSetLocal(RegisterLocal(reg));
  }
}

void RegExpMacroAssemblerWasm::WriteCurrentPositionToRegister(int reg,
                                                              int cp_offset) {
  out_->EmitGetLocal(kPosition);
  if (cp_offset != 0) {
    out_->EmitI32Const(cp_offset * char_size());
    out_->Emit(kExprI32Add);
  }
  out_->EmitSetLocal(RegisterLocal(reg));
}

void RegExpMacroAssemblerWasm::ReadCurrentPositionFromRegister(int reg) {
  out_->EmitGetLocal(RegisterLocal(reg));
  out_->EmitSetLocal(kPosition);
}

// Position-independent, as the stack can move when it grows.
void RegExpMacroAssemblerWasm::WriteStackPointerToRegister(int reg) {
  LoadAt(
      ExternalReference::address_of_regexp_stack_memory_top_address(isolate())
          .address());
  out_->EmitGetLocal(kStackPointer);
  out_->Emit(kExprI32Sub);
  out_->EmitSetLocal(RegisterLocal(reg));
}

void RegExpMacroAssemblerWasm::ReadStackPointerFromRegister(int reg) {
  LoadAt(
      ExternalReference::address_of_regexp_stack_memory_top_address(isolate())
          .address());
  out_->EmitGetLocal(RegisterLocal(reg));
  out_->Emit(kExprI32Sub);
  out_->EmitSetLocal(kStackPointer);
}

void RegExpMacroAssemblerWasm::IfRegisterGE(int reg, int comparand,
                                            Label* if_ge) {
  Compare(RegisterLocal(reg), comparand, kExprI32GeS);
  BranchIf(if_ge);
}

void RegExpMacroAssemblerWasm::IfRegisterLT(int reg, int comparand,
                                            Label* if_lt) {
  Compare(RegisterLocal(reg), comparand, kExprI32LtS);
  BranchIf(if_lt);
}

void RegExpMacroAssemblerWasm::IfRegisterEqPos(int reg, Label* if_eq) {
  out_->EmitGetLocal(RegisterLocal(reg));
  out_->EmitGetLocal(kPosition);
  out_->Emit(kExprI32Eq);
  BranchIf(if_eq);
}

void RegExpMacroAssemblerWasm::Push(uint32_t local) {
  out_->EmitGetLocal(kStackPointer);
  out_->EmitI32Const(-RegExpStack::kSlotSize);
  out_->Emit(kExprI32Add);
  out_->EmitTeeLocal(kStackPointer);
  out_->EmitGetLocal(local);
  Store32();
}

// Leaves the value on the wasm stack.
void RegExpMacroAssemblerWasm::Pop() {
  out_->EmitGetLocal(kStackPointer);
  Load32();
  AddTo(kStackPointer, RegExpStack::kSlotSize);
}

void RegExpMacroAssemblerWasm::CheckStackLimit() {
  out_->EmitGetLocal(kStackPointer);
  LoadAt(ExternalReference::address_of_regexp_stack_limit_address(isolate())
             .address());
  out_->Emit(kExprI32LeU);
  If();
  out_->EmitGetLocal(kIsolate);
  out_->EmitGetLocal(kStackPointer);
  Call(&GrowBacktrackStack);
  out_->EmitTeeLocal(kStackPointer);
  out_->Emit(kExprI32Eqz);
  If();
  out_->EmitI32Const(EXCEPTION);
  out_->EmitSetLocal(kResult);
  GoTo(&return_label_);
  End();
  End();
}

void RegExpMacroAssemblerWasm::PushBacktrack(Label* label) {
  int block = BlockOf(label);
  AddTarget(block);
  out_->EmitI32Const(blocks_[block].target);
  out_->EmitSetLocal(kTemp0);
  Push(kTemp0);
  CheckStackLimit();
}

void RegExpMacroAssemblerWasm::PushCurrentPosition() {
  Push(kPosition);
  CheckStackLimit();
}

void RegExpMacroAssemblerWasm::PushRegister(int reg,
                                            StackCheckFlag check_stack_limit) {
  Push(RegisterLocal(reg));
  if (check_stack_limit == StackCheckFlag::kCheckStackLimit) CheckStackLimit();
}

void RegExpMacroAssemblerWasm::PopCurrentPosition() {
  Pop();
  out_->EmitSetLocal(kPosition);
}

void RegExpMacroAssemblerWasm::PopRegister(int reg) {
  Pop();
  out_->EmitSetLocal(RegisterLocal(reg));
}

void RegExpMacroAssemblerWasm::CheckFixedLengthLoop(
    Label* on_tos_equals_current_position) {
  out_->EmitGetLocal(kStackPointer);
  Load32();
  out_->EmitGetLocal(kPosition);
  out_->Emit(kExprI32Eq);
  If();
  AddTo(kStackPointer, RegExpStack::kSlotSize);
  GoTo(on_tos_equals_current_position);
  End();
}

// --- The subject -------------------------------------------------------------

void RegExpMacroAssemblerWasm::LoadCurrentCharacterUnchecked(int cp_offset,
                                                             int characters) {
  int offset = cp_offset * char_size();
  out_->EmitGetLocal(kInputEnd);
  out_->EmitGetLocal(kPosition);
  out_->Emit(kExprI32Add);
  if (offset < 0) {
    out_->EmitI32Const(offset);
    out_->Emit(kExprI32Add);
    offset = 0;
  }
  switch (characters * char_size()) {
    case 1:
      out_->Emit(kExprI32LoadMem8U);
      break;
    case 2:
      out_->Emit(kExprI32LoadMem16U);
      break;
    case 4:
      out_->Emit(kExprI32LoadMem);
      break;
    default:
      UNREACHABLE();
  }
  out_->EmitU32V(0);  // It may be unaligned.
  out_->EmitU32V(offset);
  out_->EmitSetLocal(kCharacter);
}

void RegExpMacroAssemblerWasm::CheckPosition(int cp_offset,
                                             Label* on_outside_input) {
  if (cp_offset >= 0) {
    Compare(kPosition, -cp_offset * char_size(), kExprI32GeS);
  } else {
    out_->EmitGetLocal(kPosition);
    out_->EmitI32Const(cp_offset * char_size());
    out_->Emit(kExprI32Add);
    out_->EmitGetLocal(kStringStartMinusOne);
    out_->Emit(kExprI32LeS);
  }
  BranchIf(on_outside_input);
}

void RegExpMacroAssemblerWasm::SetCurrentPositionFromEnd(int by) {
  Compare(kPosition, -by * char_size(), kExprI32LtS);
  If();
  out_->EmitI32Const(-by * char_size());
  out_->EmitSetLocal(kPosition);
  // On RegExp code entry (where this operation is used), the character before
  // the current position is expected to be already loaded.
  // We have advanced the position, so it's safe to read backwards.
  LoadCurrentCharacterUnchecked(-1, 1);
  End();
}

void RegExpMacroAssemblerWasm::CheckAtStart(int cp_offset, Label* on_at_start) {
  out_->EmitGetLocal(kPosition);
  out_->EmitI32Const((cp_offset - 1) * char_size());
  out_->Emit(kExprI32Add);
  out_->EmitGetLocal(kStringStartMinusOne);
  out_->Emit(kExprI32Eq);
  BranchIf(on_at_start);
}

void RegExpMacroAssemblerWasm::CheckNotAtStart(int cp_offset,
                                               Label* on_not_at_start) {
  out_->EmitGetLocal(kPosition);
  out_->EmitI32Const((cp_offset - 1) * char_size());
  out_->Emit(kExprI32Add);
  out_->EmitGetLocal(kStringStartMinusOne);
  out_->Emit(kExprI32Ne);
  BranchIf(on_not_at_start);
}

void RegExpMacroAssemblerWasm::CheckCharacter(uint32_t c, Label* on_equal) {
  Compare(kCharacter, c, kExprI32Eq);
  BranchIf(on_equal);
}

void RegExpMacroAssemblerWasm::CheckNotCharacter(uint32_t c,
                                                 Label* on_not_equal) {
  Compare(kCharacter, c, kExprI32Ne);
  BranchIf(on_not_equal);
}

void RegExpMacroAssemblerWasm::CheckCharacterAfterAnd(uint32_t c, uint32_t mask,
                                                      Label* on_equal) {
  Compare(kCharacter, mask, kExprI32And);
  out_->EmitI32Const(c);
  out_->Emit(kExprI32Eq);
  BranchIf(on_equal);
}

void RegExpMacroAssemblerWasm::CheckNotCharacterAfterAnd(uint32_t c,
                                                         uint32_t mask,
                                                         Label* on_not_equal) {
  Compare(kCharacter, mask, kExprI32And);
  out_->EmitI32Const(c);
  out_->Emit(kExprI32Ne);
  BranchIf(on_not_equal);
}

void RegExpMacroAssemblerWasm::CheckNotCharacterAfterMinusAnd(
    base::uc16 c, base::uc16 minus, base::uc16 mask, Label* on_not_equal) {
  Compare(kCharacter, minus, kExprI32Sub);
  out_->EmitI32Const(mask);
  out_->Emit(kExprI32And);
  out_->EmitI32Const(c);
  out_->Emit(kExprI32Ne);
  BranchIf(on_not_equal);
}

void RegExpMacroAssemblerWasm::CheckCharacterLT(base::uc16 limit,
                                                Label* on_less) {
  Compare(kCharacter, limit, kExprI32LtU);
  BranchIf(on_less);
}

void RegExpMacroAssemblerWasm::CheckCharacterGT(base::uc16 limit,
                                                Label* on_greater) {
  Compare(kCharacter, limit, kExprI32GtU);
  BranchIf(on_greater);
}

void RegExpMacroAssemblerWasm::CheckCharacterInRange(base::uc16 from,
                                                     base::uc16 to,
                                                     Label* on_in_range) {
  Compare(kCharacter, from, kExprI32Sub);
  out_->EmitI32Const(to - from);
  out_->Emit(kExprI32LeU);
  BranchIf(on_in_range);
}

void RegExpMacroAssemblerWasm::CheckCharacterNotInRange(
    base::uc16 from, base::uc16 to, Label* on_not_in_range) {
  Compare(kCharacter, from, kExprI32Sub);
  out_->EmitI32Const(to - from);
  out_->Emit(kExprI32GtU);
  BranchIf(on_not_in_range);
}

void RegExpMacroAssemblerWasm::CheckBitInTable(Handle<ByteArray> table,
                                               Label* on_bit_set) {
  // The table fits in two constants.
  static_assert(kTableSize == 128);
  uint64_t bits[2] = {0, 0};
  for (int i = 0; i < kTableSize; ++i) {
    if (table->get(i)) bits[i / 64] |= uint64_t{1} << (i % 64);
  }
  out_->EmitI64Const(static_cast<int64_t>(bits[1]));
  out_->EmitI64Const(static_cast<int64_t>(bits[0]));
  Compare(kCharacter, 64, kExprI32And);
  out_->Emit(kExprSelect);
  out_->EmitGetLocal(kCharacter);
  out_->Emit(kExprI64UConvertI32);
  out_->Emit(kExprI64ShrU);  // By the character modulo 64.
  out_->Emit(kExprI32ConvertI64);
  out_->EmitI32Const(1);
  out_->Emit(kExprI32And);
  BranchIf(on_bit_set);
}

void RegExpMacroAssemblerWasm::SkipUntilBitInTable(
    int cp_offset, Handle<ByteArray> table, Handle<ByteArray> nibble_table,
    int advance_by, Label* on_match, Label* on_no_match) {
  Label loop;
  Bind(&loop);
  LoadCurrentCharacter(cp_offset, on_no_match, true);
  CheckBitInTable(table, on_match);
  AdvanceCurrentPosition(advance_by);
  GoTo(&loop);
}

void RegExpMacroAssemblerWasm::CheckSpecialClassRanges(
    StandardCharacterSet type, Label* on_no_match) {
  DCHECK(CanOptimizeSpecialClassRanges(type));
  switch (type) {
    case StandardCharacterSet::kWhitespace: {
      DCHECK_EQ(mode(), LATIN1);
      Label success;
      CheckCharacter(' ', &success);
      CheckCharacterInRange('\t', '\r', &success);
      CheckNotCharacter(0x00A0, on_no_match);
      Bind(&success);
      break;
    }
    case StandardCharacterSet::kNotWhitespace:
      UNREACHABLE();
    case StandardCharacterSet::kDigit:
      CheckCharacterNotInRange('0', '9', on_no_match);
      break;
    case StandardCharacterSet::kNotDigit:
      CheckCharacterInRange('0', '9', on_no_match);
      break;
    case StandardCharacterSet::kNotLineTerminator:
      CheckCharacter('\n', on_no_match);
      CheckCharacter('\r', on_no_match);
      if (mode() == UC16) CheckCharacterInRange(0x2028, 0x2029, on_no_match);
      break;
    case StandardCharacterSet::kLineTerminator: {
      Label success;
      CheckCharacter('\n', &success);
      if (mode() == UC16) CheckCharacterInRange(0x2028, 0x2029, &success);
      CheckNotCharacter('\r', on_no_match);
      Bind(&success);
      break;
    }
    case StandardCharacterSet::kWord:
    case StandardCharacterSet::kNotWord: {
      bool is_word = type == StandardCharacterSet::kWord;
      Label done;
      if (mode() != LATIN1) {
        // The map only covers Latin-1.
        CheckCharacterGT('z', is_word ? on_no_match : &done);
      }
      out_->EmitGetLocal(kCharacter);
      out_->Emit(kExprI32LoadMem8U);
      out_->EmitU32V(0);
      out_->EmitU32V(static_cast<uint32_t>(word_character_map_address()));
      if (is_word) {
        BranchIfNot(on_no_match);
      } else {
        BranchIf(on_no_match);
      }
      if (done.is_linked()) Bind(&done);
      break;
    }
    case StandardCharacterSet::kEverything:
      break;
  }
}

void RegExpMacroAssemblerWasm::CheckNotBackReference(int start_reg,
                                                     bool read_backward,
                                                     Label* on_no_match) {
  CheckNotBackReference(start_reg, read_backward, &CompareBytes, on_no_match);
}

void RegExpMacroAssemblerWasm::CheckNotBackReferenceIgnoreCase(
    int start_reg, bool read_backward, bool unicode, Label* on_no_match) {
  CheckNotBackReference(start_reg, read_backward,
                        mode() == LATIN1 ? &CompareLatin1IgnoreCase
                        : unicode        ? &CaseInsensitiveCompareUnicode
                                         : &CaseInsensitiveCompareNonUnicode,
                        on_no_match);
}

void RegExpMacroAssemblerWasm::CheckNotBackReference(
    int start_reg, bool read_backward,
    int (*compare)(Address, Address, size_t, Isolate*), Label* on_no_match) {
  constexpr uint32_t kLength = kTemp0;
  out_->EmitGetLocal(RegisterLocal(start_reg + 1));
  out_->EmitGetLocal(RegisterLocal(start_reg));
  out_->Emit(kExprI32Sub);
  out_->EmitTeeLocal(kLength);
  // The capture registers are either both set or both cleared. If the length is
  // zero, the capture is either empty or cleared, and matches in both cases.
  If();
  // Are there enough characters left?
  if (read_backward) {
    out_->EmitGetLocal(kPosition);
    out_->EmitGetLocal(kStringStartMinusOne);
    out_->EmitGetLocal(kLength);
    out_->Emit(kExprI32Add);
    out_->Emit(kExprI32LeS);
  } else {
    out_->EmitGetLocal(kPosition);
    out_->EmitGetLocal(kLength);
    out_->Emit(kExprI32Add);
    out_->EmitI32Const(0);
    out_->Emit(kExprI32GtS);
  }
  BranchIf(on_no_match);
  out_->EmitGetLocal(kInputEnd);
  out_->EmitGetLocal(RegisterLocal(start_reg));
  out_->Emit(kExprI32Add);
  out_->EmitGetLocal(kInputEnd);
  out_->EmitGetLocal(kPosition);
  out_->Emit(kExprI32Add);
  if (read_backward) {
    out_->EmitGetLocal(kLength);
    out_->Emit(kExprI32Sub);
  }
  out_->EmitGetLocal(kLength);
  out_->EmitGetLocal(kIsolate);
  Call(compare);
  BranchIfNot(on_no_match);
  out_->EmitGetLocal(kPosition);
  out_->EmitGetLocal(kLength);
  out_->Emit(read_backward ? kExprI32Sub : kExprI32Add);
  out_->EmitSetLocal(kPosition);
  End();
}

// --- The rest of the function ------------------------------------------------

void RegExpMacroAssemblerWasm::StoreStackPointer() {
  out_->EmitI32Const(static_cast<int32_t>(
      ExternalReference::address_of_regexp_stack_stack_pointer(isolate())
          .address()));
  out_->EmitGetLocal(kStackPointer);
  Store32();
}

void RegExpMacroAssemblerWasm::CheckInterrupts() {
  // To request an interrupt is to set the stack limit to an address that every
  // stack pointer is below: StackGuard::kInterruptLimit. The code uses no stack
  // of V8's itself.
  out_->EmitI32Const(
      static_cast<int32_t>(isolate()->stack_guard()->address_of_jslimit()));
  out_->EmitWithPrefix(kExprI32AtomicLoad);
  out_->EmitU32V(2);
  out_->EmitU32V(0);
  out_->EmitI32Const(-8);
  out_->Emit(kExprI32GeU);
  If();
  StoreStackPointer();
  out_->EmitGetLocal(kIsolate);
  out_->EmitGetLocal(kStartIndex);
  out_->EmitGetLocal(kCallOrigin);
  out_->EmitGetLocal(kSubject);
  out_->EmitGetLocal(kInputLength);
  out_->EmitGetLocal(kInputEnd);
  Call(&HandleInterrupts);
  out_->EmitTeeLocal(kTemp64);
  out_->EmitI64Const(32);
  out_->Emit(kExprI64ShrU);
  out_->Emit(kExprI32ConvertI64);
  out_->EmitSetLocal(kTemp0);
  out_->EmitGetLocal(kTemp64);
  out_->Emit(kExprI32ConvertI64);
  out_->EmitTeeLocal(kSubject);
  out_->Emit(kExprI32Eqz);
  If();
  out_->EmitGetLocal(kTemp0);
  out_->EmitSetLocal(kResult);
  GoTo(&return_label_);
  End();
  out_->EmitGetLocal(kTemp0);
  out_->EmitSetLocal(kInputEnd);
  // Another regexp may have grown the stack.
  LoadAt(ExternalReference::address_of_regexp_stack_stack_pointer(isolate())
             .address());
  out_->EmitSetLocal(kStackPointer);
  End();
}

void RegExpMacroAssemblerWasm::EmitEntry() {
  Bind(&entry_label_);
  LoadAt(ExternalReference::address_of_regexp_stack_stack_pointer(isolate())
             .address());
  out_->EmitSetLocal(kStackPointer);
  LoadAt(
      ExternalReference::address_of_regexp_stack_memory_top_address(isolate())
          .address());
  out_->EmitGetLocal(kStackPointer);
  out_->Emit(kExprI32Sub);
  out_->EmitSetLocal(kStackBase);
  out_->EmitGetLocal(kInputEnd);
  out_->EmitGetLocal(kInputLength);
  out_->Emit(kExprI32Sub);
  out_->EmitSetLocal(kInputLength);
  CheckInterrupts();

  out_->EmitI32Const(0);
  out_->EmitGetLocal(kInputLength);
  out_->Emit(kExprI32Sub);
  out_->EmitTeeLocal(kPosition);
  for (int i = 0; i < char_size(); ++i) {
    out_->EmitGetLocal(kStartIndex);
    out_->Emit(kExprI32Sub);
  }
  out_->EmitI32Const(char_size());
  out_->Emit(kExprI32Sub);
  out_->EmitSetLocal(kStringStartMinusOne);
  // The character before the start, or a newline.
  out_->EmitI32Const('\n');
  out_->EmitSetLocal(kCharacter);
  out_->EmitGetLocal(kStartIndex);
  If();
  LoadCurrentCharacterUnchecked(-1, 1);
  End();

  // Global regexps go on from here.
  Bind(&restart_label_);
  if (num_saved_registers_ > 0) ClearRegisters(0, num_saved_registers_ - 1);
  GoTo(&start_label_);
}

void RegExpMacroAssemblerWasm::EmitSuccess() {
  Bind(&success_label_);
  for (int i = 0; i < num_saved_registers_; ++i) {
    // From a position to an index.
    out_->EmitGetLocal(kOutput);
    out_->EmitGetLocal(RegisterLocal(i));
    out_->EmitGetLocal(kInputLength);
    out_->Emit(kExprI32Add);
    if (mode() == UC16) {
      out_->EmitI32Const(1);
      out_->Emit(kExprI32ShrS);
    }
    out_->EmitGetLocal(kStartIndex);
    out_->Emit(kExprI32Add);
    Store32(i * kIntSize);
  }
  if (!global()) {
    out_->EmitI32Const(SUCCESS);
    out_->EmitSetLocal(kResult);
    GoTo(&exit_label_);
    return;
  }

  AddTo(kSuccesses, 1);
  // Is there room for another set of captures?
  AddTo(kOutputSize, -num_saved_registers_);
  Compare(kOutputSize, num_saved_registers_, kExprI32LtS);
  BranchIf(&exit_label_);
  AddTo(kOutput, num_saved_registers_ * kIntSize);
  LoadAt(
      ExternalReference::address_of_regexp_stack_memory_top_address(isolate())
          .address());
  out_->EmitGetLocal(kStackBase);
  out_->Emit(kExprI32Sub);
  out_->EmitSetLocal(kStackPointer);

  Label restart;
  if (global_with_zero_length_check()) {
    out_->EmitGetLocal(kPosition);
    out_->EmitGetLocal(RegisterLocal(0));
    out_->Emit(kExprI32Ne);
    BranchIf(&restart);
    // An empty match at the end is the last one.
    out_->EmitGetLocal(kPosition);
    BranchIfNot(&exit_label_);
    Label advance;
    Bind(&advance);
    AdvanceCurrentPosition(1);
    if (global_unicode()) CheckNotInSurrogatePair(0, &advance);
  }
  Bind(&restart);
  LoadCurrentCharacterUnchecked(-1, 1);
  GoTo(&restart_label_);
}

DirectHandle<HeapObject> RegExpMacroAssemblerWasm::GetCode(
    DirectHandle<String> source, RegExpFlags flags) {
  EmitEntry();
  EmitSuccess();

  Bind(&backtrack_label_);
  CheckInterrupts();
  if (has_backtrack_limit()) {
    AddTo(kBacktracks, 1);
    Compare(kBacktracks, backtrack_limit(), kExprI32Eq);
    If();
    if (can_fallback()) {
      out_->EmitI32Const(FALLBACK_TO_EXPERIMENTAL);
      out_->EmitSetLocal(kResult);
      GoTo(&return_label_);
    } else {
      // Can't fallback, so we treat it as a failed match.
      Fail();
    }
    End();
  }
  Pop();
  out_->EmitSetLocal(kTarget);
  Jump(kDispatch);

  Bind(&exit_label_);
  if (global()) {
    out_->EmitGetLocal(kSuccesses);
    out_->EmitSetLocal(kResult);
  }
  Bind(&return_label_);
  LoadAt(
      ExternalReference::address_of_regexp_stack_memory_top_address(isolate())
          .address());
  out_->EmitGetLocal(kStackBase);
  out_->Emit(kExprI32Sub);
  out_->EmitSetLocal(kStackPointer);
  StoreStackPointer();
  out_->EmitGetLocal(kResult);
  out_->Emit(kExprReturn);
  blocks_[block_].end = out_->GetPosition();
  blocks_[block_].last_branch = branches_.size();
  block_ = -1;

  if (num_registers_ > kMaxRegisters) return {};
  for (int i = kParameterCount; i < kTemp64; ++i) out_->AddLocal(kWasmI32);
  out_->AddLocal(kWasmI64);
  for (int i = 0; i < num_registers_; ++i) out_->AddLocal(kWasmI32);
  Layout(this).Run();
  if (out_->GetPosition() > kMaxFunctionSize) return {};
  ZoneBuffer module(zone());
  wasm_chunk::WriteModule(module_, &module);
  Address slot = wasm_chunk::LoadForIsolate(isolate(), base::VectorOf(module), 1);
  if (slot == kNullAddress) return {};

  // Callers call a Code's entry as a C function, which is what the slot is.
  // There are no instructions on the heap.
  IndirectHandle<Code> code = isolate()->factory()->NewCode({
      .kind = CodeKind::REGEXP,
      .builtin = Builtin::kNoBuiltinId,
      .osr_offset = BytecodeOffset::None(),
      .source_position_table = isolate()->factory()->empty_trusted_byte_array(),
      .instruction_start = slot,
  });
  wasm_chunk::UnloadWithCode(isolate(), code, slot, 1, module.size());
  return code;
}

RegExpMacroAssembler::IrregexpImplementation
RegExpMacroAssemblerWasm::Implementation() {
  return kWasmImplementation;
}

}  // namespace internal
}  // namespace v8

#endif  // V8_HOST_ARCH_WASM32
