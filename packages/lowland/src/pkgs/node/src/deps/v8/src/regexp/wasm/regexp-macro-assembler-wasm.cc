// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "src/regexp/wasm/regexp-macro-assembler-wasm.h"

#include <algorithm>
#include <string.h>

#include "src/codegen/external-reference.h"
#include "src/execution/isolate.h"
#include "src/execution/stack-guard.h"
#include "src/heap/factory.h"
#include "src/objects/code-inl.h"
#include "src/objects/fixed-array-inl.h"
#include "src/regexp/regexp-stack.h"
#include "src/regexp/special-case.h"

#if V8_HOST_ARCH_WASM32

namespace v8 {
namespace internal {

using wasm_chunk::Bytes;
using wasm_chunk::kI32;
using wasm_chunk::kI64;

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

enum : uint8_t {
  kUnreachable = 0x00,
  kBlock = 0x02,
  kLoop = 0x03,
  kIf = 0x04,
  kEnd = 0x0b,
  kBr = 0x0c,
  kBrIf = 0x0d,
  kBrTable = 0x0e,
  kReturn = 0x0f,
  kCallIndirect = 0x11,
  kSelect = 0x1b,
  kLocalGet = 0x20,
  kLocalSet = 0x21,
  kLocalTee = 0x22,
  kI32Load = 0x28,
  kI32Load8U = 0x2d,
  kI32Load16U = 0x2f,
  kI32Store = 0x36,
  kI32Const = 0x41,
  kI64Const = 0x42,
  kI32Eqz = 0x45,
  kI32Eq = 0x46,
  kI32Ne = 0x47,
  kI32LtS = 0x48,
  kI32LtU = 0x49,
  kI32GtS = 0x4a,
  kI32GtU = 0x4b,
  kI32LeS = 0x4c,
  kI32LeU = 0x4d,
  kI32GeS = 0x4e,
  kI32GeU = 0x4f,
  kI32Add = 0x6a,
  kI32Sub = 0x6b,
  kI32And = 0x71,
  kI32Xor = 0x73,
  kI32ShrS = 0x75,
  kI64ShrU = 0x88,
  kI32WrapI64 = 0xa7,
  kI64ExtendI32U = 0xad,
  kAtomicPrefix = 0xfe,
  kI32AtomicLoad = 0x10,
};

// More would mostly cost time in the engine's compiler.
constexpr int kMaxRegisters = 2000;

// Called from generated code when an interrupt is pending. Returns the subject,
// which may have moved, and the end of its characters in the upper half, or 0
// and the result to end with.
uint64_t HandleInterrupts(Isolate* isolate, int start_index, int call_origin,
                          Address subject, uint32_t byte_length,
                          const uint8_t* input_end) {
  const uint8_t* input_start = input_end - byte_length;
  // There is no return address to update: tables slots don't move.
  Address return_address = kNullAddress;
  int result = NativeRegExpMacroAssembler::CheckStackGuardState(
      isolate, start_index, static_cast<RegExp::CallOrigin>(call_origin),
      &return_address, Tagged<InstructionStream>(), &subject, &input_start,
      &input_end, 0);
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
constexpr uint8_t TypeOf() {
  return sizeof(T) == 8 ? kI64 : kI32;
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
      : masm_(masm), blocks_(masm->blocks_), root_(static_cast<int>(blocks_.size())) {}

  Bytes Run() {
    do {
      Order();
      FindDominators();
    } while (AddTargets());
    FindChildren();
    Emit();
    return std::move(out_);
  }

 private:
  struct Node {
    int order = -1;  // In reverse postorder. Negative if it can't be reached.
    int dominator = -1;
    int forward_edges = 0;
    bool is_loop = false;
    int label = -1;       // The index of its block in labels_ while that is open.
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
      ForEachSuccessor(node, [&](int s) { stack.back().successors.push_back(s); });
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
      if (node != root_) nodes_[nodes_[node].dominator].children.push_back(node);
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

  void Open(uint8_t op) {
    out_.push_back(op);
    out_.push_back(wasm_chunk::kVoid);
    ++labels_;
  }
  void Close() {
    out_.push_back(kEnd);
    --labels_;
  }
  void EmitBr(uint8_t op, int label, int nesting) {
    out_.push_back(op);
    wasm_chunk::AppendU32(&out_, labels_ - 1 - label + nesting);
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
        Open(kLoop);
        work.push_back(-1);
      }
      int inlined = InlineSuccessor(id);
      // They are in reverse postorder, and the last one's label is outermost.
      for (size_t i = node.children.size(); i-- > 0;) {
        int child = node.children[i];
        if (child == inlined) continue;
        nodes_[child].label = labels_;
        Open(kBlock);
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
    out_.push_back(kUnreachable);
  }

  void EmitDispatch() {
    const std::vector<int>& targets = masm_->targets_;
    out_.push_back(kLocalGet);
    wasm_chunk::AppendU32(&out_, kTarget);
    out_.push_back(kBrTable);
    wasm_chunk::AppendU32(&out_, static_cast<uint32_t>(targets.size() - 1));
    for (int target : targets) {
      wasm_chunk::AppendU32(&out_, labels_ - 1 - nodes_[target].label);
    }
  }

  void EmitCode(int id) {
    const Block& block = blocks_[id];
    const Bytes& code = masm_->code_;
    size_t position = block.start;
    auto copy_to = [&](size_t end) {
      out_.insert(out_.end(), code.begin() + position, code.begin() + end);
      position = end;
    };
    int inlined = InlineSuccessor(id);
    for (size_t i = block.first_branch; i < block.last_branch; ++i) {
      const Branch& branch = masm_->branches_[i];
      copy_to(branch.position);
      if (branch.to == kDispatch) {
        EmitBr(kBr, nodes_[root_].loop_label, branch.nesting);
        continue;
      }
      if (branch.to == inlined) continue;
      uint8_t op = branch.is_conditional ? kBrIf : kBr;
      const Node& to = nodes_[branch.to];
      if (!IsBackward(id, branch.to)) {
        EmitBr(op, to.label, branch.nesting);
      } else if (Dominates(branch.to, id)) {
        EmitBr(op, to.loop_label, branch.nesting);
      } else {
        if (branch.is_conditional) {
          out_.push_back(kIf);
          out_.push_back(wasm_chunk::kVoid);
        }
        out_.push_back(kI32Const);
        wasm_chunk::AppendI64(&out_, blocks_[branch.to].target);
        out_.push_back(kLocalSet);
        wasm_chunk::AppendU32(&out_, kTarget);
        EmitBr(kBr, nodes_[root_].loop_label,
               branch.nesting + branch.is_conditional);
        if (branch.is_conditional) out_.push_back(kEnd);
      }
    }
    copy_to(block.end);
  }

  RegExpMacroAssemblerWasm* const masm_;
  const std::vector<Block>& blocks_;
  const int root_;
  std::vector<Node> nodes_;
  std::vector<int> order_;
  int labels_ = 0;
  Bytes out_;
};

RegExpMacroAssemblerWasm::RegExpMacroAssemblerWasm(Isolate* isolate, Zone* zone,
                                                   Mode mode,
                                                   int registers_to_save)
    : NativeRegExpMacroAssembler(isolate, zone, mode),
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

void RegExpMacroAssemblerWasm::I32Const(int32_t value) {
  Op(kI32Const);
  wasm_chunk::AppendI64(&code_, value);
}

void RegExpMacroAssemblerWasm::I64Const(int64_t value) {
  Op(kI64Const);
  wasm_chunk::AppendI64(&code_, value);
}

void RegExpMacroAssemblerWasm::Get(uint32_t local) {
  Op(kLocalGet);
  U32(local);
}

void RegExpMacroAssemblerWasm::Set(uint32_t local) {
  Op(kLocalSet);
  U32(local);
}

void RegExpMacroAssemblerWasm::Tee(uint32_t local) {
  Op(kLocalTee);
  U32(local);
}

void RegExpMacroAssemblerWasm::AddTo(uint32_t local, int by) {
  Get(local);
  I32Const(by);
  Op(kI32Add);
  Set(local);
}

void RegExpMacroAssemblerWasm::Load32(uint32_t offset) {
  Op(kI32Load);
  U32(2);
  U32(offset);
}

void RegExpMacroAssemblerWasm::Store32(uint32_t offset) {
  Op(kI32Store);
  U32(2);
  U32(offset);
}

void RegExpMacroAssemblerWasm::LoadAt(Address address) {
  I32Const(static_cast<int32_t>(address));
  Load32();
}

void RegExpMacroAssemblerWasm::If() {
  Op(kIf);
  Op(wasm_chunk::kVoid);
  ++nesting_;
}

void RegExpMacroAssemblerWasm::End() {
  Op(kEnd);
  --nesting_;
}

template <typename R, typename... Args>
void RegExpMacroAssemblerWasm::Call(R (*function)(Args...)) {
  Bytes type = wasm_chunk::MakeType({TypeOf<Args>()...}, {TypeOf<R>()});
  auto it = std::find(types_.begin(), types_.end(), type);
  uint32_t index = static_cast<uint32_t>(it - types_.begin());
  if (it == types_.end()) types_.push_back(type);
  I32Const(static_cast<int32_t>(reinterpret_cast<Address>(function)));
  Op(kCallIndirect);
  U32(index);
  U32(0);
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
  blocks_[block].start = code_.size();
  blocks_[block].first_branch = branches_.size();
  blocks_[block].is_bound = true;
  block_ = block;
}

void RegExpMacroAssemblerWasm::Jump(int block) {
  if (block_ < 0) return;
  branches_.push_back({code_.size(), block, false, nesting_});
  if (nesting_ > 0) return;
  // What follows, up to the next label, can't be reached.
  blocks_[block_].end = code_.size();
  blocks_[block_].last_branch = branches_.size();
  block_ = -1;
}

void RegExpMacroAssemblerWasm::GoTo(Label* label) {
  Jump(BlockOf(label ? label : &backtrack_label_));
}

void RegExpMacroAssemblerWasm::BranchIf(Label* to) {
  int block = BlockOf(to ? to : &backtrack_label_);
  branches_.push_back({code_.size(), block, true, nesting_});
}

void RegExpMacroAssemblerWasm::BranchIfNot(Label* to) {
  Op(kI32Eqz);
  BranchIf(to);
}

// GetCode() writes the code that this shares.
void RegExpMacroAssemblerWasm::Backtrack() { GoTo(&backtrack_label_); }

void RegExpMacroAssemblerWasm::Fail() {
  if (!global()) {
    I32Const(FAILURE);
    Set(kResult);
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
                                       uint8_t op) {
  Get(local);
  I32Const(constant);
  Op(op);
}

void RegExpMacroAssemblerWasm::AdvanceCurrentPosition(int by) {
  if (by != 0) AddTo(kPosition, by * char_size());
}

void RegExpMacroAssemblerWasm::AdvanceRegister(int reg, int by) {
  if (by != 0) AddTo(RegisterLocal(reg), by);
}

void RegExpMacroAssemblerWasm::SetRegister(int reg, int to) {
  I32Const(to);
  Set(RegisterLocal(reg));
}

void RegExpMacroAssemblerWasm::ClearRegisters(int reg_from, int reg_to) {
  for (int reg = reg_from; reg <= reg_to; ++reg) {
    Get(kStringStartMinusOne);
    Set(RegisterLocal(reg));
  }
}

void RegExpMacroAssemblerWasm::WriteCurrentPositionToRegister(int reg,
                                                              int cp_offset) {
  Get(kPosition);
  if (cp_offset != 0) {
    I32Const(cp_offset * char_size());
    Op(kI32Add);
  }
  Set(RegisterLocal(reg));
}

void RegExpMacroAssemblerWasm::ReadCurrentPositionFromRegister(int reg) {
  Get(RegisterLocal(reg));
  Set(kPosition);
}

// Position-independent, as the stack can move when it grows.
void RegExpMacroAssemblerWasm::WriteStackPointerToRegister(int reg) {
  LoadAt(ExternalReference::address_of_regexp_stack_memory_top_address(
             isolate())
             .address());
  Get(kStackPointer);
  Op(kI32Sub);
  Set(RegisterLocal(reg));
}

void RegExpMacroAssemblerWasm::ReadStackPointerFromRegister(int reg) {
  LoadAt(ExternalReference::address_of_regexp_stack_memory_top_address(
             isolate())
             .address());
  Get(RegisterLocal(reg));
  Op(kI32Sub);
  Set(kStackPointer);
}

void RegExpMacroAssemblerWasm::IfRegisterGE(int reg, int comparand,
                                            Label* if_ge) {
  Compare(RegisterLocal(reg), comparand, kI32GeS);
  BranchIf(if_ge);
}

void RegExpMacroAssemblerWasm::IfRegisterLT(int reg, int comparand,
                                            Label* if_lt) {
  Compare(RegisterLocal(reg), comparand, kI32LtS);
  BranchIf(if_lt);
}

void RegExpMacroAssemblerWasm::IfRegisterEqPos(int reg, Label* if_eq) {
  Get(RegisterLocal(reg));
  Get(kPosition);
  Op(kI32Eq);
  BranchIf(if_eq);
}

void RegExpMacroAssemblerWasm::Push(uint32_t local) {
  Get(kStackPointer);
  I32Const(-RegExpStack::kSlotSize);
  Op(kI32Add);
  Tee(kStackPointer);
  Get(local);
  Store32();
}

// Leaves the value on the wasm stack.
void RegExpMacroAssemblerWasm::Pop() {
  Get(kStackPointer);
  Load32();
  AddTo(kStackPointer, RegExpStack::kSlotSize);
}

void RegExpMacroAssemblerWasm::CheckStackLimit() {
  Get(kStackPointer);
  LoadAt(ExternalReference::address_of_regexp_stack_limit_address(isolate())
             .address());
  Op(kI32LeU);
  If();
  Get(kIsolate);
  Get(kStackPointer);
  Call(&GrowBacktrackStack);
  Tee(kStackPointer);
  Op(kI32Eqz);
  If();
  I32Const(EXCEPTION);
  Set(kResult);
  GoTo(&return_label_);
  End();
  End();
}

void RegExpMacroAssemblerWasm::PushBacktrack(Label* label) {
  int block = BlockOf(label);
  AddTarget(block);
  I32Const(blocks_[block].target);
  Set(kTemp0);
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
  Set(kPosition);
}

void RegExpMacroAssemblerWasm::PopRegister(int reg) {
  Pop();
  Set(RegisterLocal(reg));
}

void RegExpMacroAssemblerWasm::CheckFixedLengthLoop(
    Label* on_tos_equals_current_position) {
  Get(kStackPointer);
  Load32();
  Get(kPosition);
  Op(kI32Eq);
  If();
  AddTo(kStackPointer, RegExpStack::kSlotSize);
  GoTo(on_tos_equals_current_position);
  End();
}

// --- The subject -------------------------------------------------------------

void RegExpMacroAssemblerWasm::LoadCurrentCharacterUnchecked(int cp_offset,
                                                             int characters) {
  int offset = cp_offset * char_size();
  Get(kInputEnd);
  Get(kPosition);
  Op(kI32Add);
  if (offset < 0) {
    I32Const(offset);
    Op(kI32Add);
    offset = 0;
  }
  switch (characters * char_size()) {
    case 1:
      Op(kI32Load8U);
      break;
    case 2:
      Op(kI32Load16U);
      break;
    case 4:
      Op(kI32Load);
      break;
    default:
      UNREACHABLE();
  }
  U32(0);  // It may be unaligned.
  U32(offset);
  Set(kCharacter);
}

void RegExpMacroAssemblerWasm::CheckPosition(int cp_offset,
                                             Label* on_outside_input) {
  if (cp_offset >= 0) {
    Compare(kPosition, -cp_offset * char_size(), kI32GeS);
  } else {
    Get(kPosition);
    I32Const(cp_offset * char_size());
    Op(kI32Add);
    Get(kStringStartMinusOne);
    Op(kI32LeS);
  }
  BranchIf(on_outside_input);
}

void RegExpMacroAssemblerWasm::SetCurrentPositionFromEnd(int by) {
  Compare(kPosition, -by * char_size(), kI32LtS);
  If();
  I32Const(-by * char_size());
  Set(kPosition);
  // On RegExp code entry (where this operation is used), the character before
  // the current position is expected to be already loaded.
  // We have advanced the position, so it's safe to read backwards.
  LoadCurrentCharacterUnchecked(-1, 1);
  End();
}

void RegExpMacroAssemblerWasm::CheckAtStart(int cp_offset, Label* on_at_start) {
  Get(kPosition);
  I32Const((cp_offset - 1) * char_size());
  Op(kI32Add);
  Get(kStringStartMinusOne);
  Op(kI32Eq);
  BranchIf(on_at_start);
}

void RegExpMacroAssemblerWasm::CheckNotAtStart(int cp_offset,
                                               Label* on_not_at_start) {
  Get(kPosition);
  I32Const((cp_offset - 1) * char_size());
  Op(kI32Add);
  Get(kStringStartMinusOne);
  Op(kI32Ne);
  BranchIf(on_not_at_start);
}

void RegExpMacroAssemblerWasm::CheckCharacter(uint32_t c, Label* on_equal) {
  Compare(kCharacter, c, kI32Eq);
  BranchIf(on_equal);
}

void RegExpMacroAssemblerWasm::CheckNotCharacter(uint32_t c,
                                                 Label* on_not_equal) {
  Compare(kCharacter, c, kI32Ne);
  BranchIf(on_not_equal);
}

void RegExpMacroAssemblerWasm::CheckCharacterAfterAnd(uint32_t c, uint32_t mask,
                                                      Label* on_equal) {
  Compare(kCharacter, mask, kI32And);
  I32Const(c);
  Op(kI32Eq);
  BranchIf(on_equal);
}

void RegExpMacroAssemblerWasm::CheckNotCharacterAfterAnd(uint32_t c,
                                                         uint32_t mask,
                                                         Label* on_not_equal) {
  Compare(kCharacter, mask, kI32And);
  I32Const(c);
  Op(kI32Ne);
  BranchIf(on_not_equal);
}

void RegExpMacroAssemblerWasm::CheckNotCharacterAfterMinusAnd(
    base::uc16 c, base::uc16 minus, base::uc16 mask, Label* on_not_equal) {
  Compare(kCharacter, minus, kI32Sub);
  I32Const(mask);
  Op(kI32And);
  I32Const(c);
  Op(kI32Ne);
  BranchIf(on_not_equal);
}

void RegExpMacroAssemblerWasm::CheckCharacterLT(base::uc16 limit,
                                                Label* on_less) {
  Compare(kCharacter, limit, kI32LtU);
  BranchIf(on_less);
}

void RegExpMacroAssemblerWasm::CheckCharacterGT(base::uc16 limit,
                                                Label* on_greater) {
  Compare(kCharacter, limit, kI32GtU);
  BranchIf(on_greater);
}

void RegExpMacroAssemblerWasm::CheckCharacterInRange(base::uc16 from,
                                                     base::uc16 to,
                                                     Label* on_in_range) {
  Compare(kCharacter, from, kI32Sub);
  I32Const(to - from);
  Op(kI32LeU);
  BranchIf(on_in_range);
}

void RegExpMacroAssemblerWasm::CheckCharacterNotInRange(
    base::uc16 from, base::uc16 to, Label* on_not_in_range) {
  Compare(kCharacter, from, kI32Sub);
  I32Const(to - from);
  Op(kI32GtU);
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
  I64Const(static_cast<int64_t>(bits[1]));
  I64Const(static_cast<int64_t>(bits[0]));
  Compare(kCharacter, 64, kI32And);
  Op(kSelect);
  Get(kCharacter);
  Op(kI64ExtendI32U);
  Op(kI64ShrU);  // By the character modulo 64.
  Op(kI32WrapI64);
  I32Const(1);
  Op(kI32And);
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
      Get(kCharacter);
      Op(kI32Load8U);
      U32(0);
      U32(static_cast<uint32_t>(word_character_map_address()));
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
  CheckNotBackReference(start_reg, read_backward, &CompareBytes,
                        on_no_match);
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
  Get(RegisterLocal(start_reg + 1));
  Get(RegisterLocal(start_reg));
  Op(kI32Sub);
  Tee(kLength);
  // The capture registers are either both set or both cleared. If the length is
  // zero, the capture is either empty or cleared, and matches in both cases.
  If();
  // Are there enough characters left?
  if (read_backward) {
    Get(kPosition);
    Get(kStringStartMinusOne);
    Get(kLength);
    Op(kI32Add);
    Op(kI32LeS);
  } else {
    Get(kPosition);
    Get(kLength);
    Op(kI32Add);
    I32Const(0);
    Op(kI32GtS);
  }
  BranchIf(on_no_match);
  Get(kInputEnd);
  Get(RegisterLocal(start_reg));
  Op(kI32Add);
  Get(kInputEnd);
  Get(kPosition);
  Op(kI32Add);
  if (read_backward) {
    Get(kLength);
    Op(kI32Sub);
  }
  Get(kLength);
  Get(kIsolate);
  Call(compare);
  BranchIfNot(on_no_match);
  Get(kPosition);
  Get(kLength);
  Op(read_backward ? kI32Sub : kI32Add);
  Set(kPosition);
  End();
}

// --- The rest of the function ------------------------------------------------

void RegExpMacroAssemblerWasm::StoreStackPointer() {
  I32Const(static_cast<int32_t>(
      ExternalReference::address_of_regexp_stack_stack_pointer(isolate())
          .address()));
  Get(kStackPointer);
  Store32();
}

void RegExpMacroAssemblerWasm::CheckInterrupts() {
  // To request an interrupt is to set the stack limit to an address that every
  // stack pointer is below: StackGuard::kInterruptLimit. The code uses no stack
  // of V8's itself.
  I32Const(
      static_cast<int32_t>(isolate()->stack_guard()->address_of_jslimit()));
  Op(kAtomicPrefix);
  Op(kI32AtomicLoad);
  U32(2);
  U32(0);
  I32Const(-8);
  Op(kI32GeU);
  If();
  StoreStackPointer();
  Get(kIsolate);
  Get(kStartIndex);
  Get(kCallOrigin);
  Get(kSubject);
  Get(kInputLength);
  Get(kInputEnd);
  Call(&HandleInterrupts);
  Tee(kTemp64);
  I64Const(32);
  Op(kI64ShrU);
  Op(kI32WrapI64);
  Set(kTemp0);
  Get(kTemp64);
  Op(kI32WrapI64);
  Tee(kSubject);
  Op(kI32Eqz);
  If();
  Get(kTemp0);
  Set(kResult);
  GoTo(&return_label_);
  End();
  Get(kTemp0);
  Set(kInputEnd);
  // Another regexp may have grown the stack.
  LoadAt(ExternalReference::address_of_regexp_stack_stack_pointer(isolate())
             .address());
  Set(kStackPointer);
  End();
}

void RegExpMacroAssemblerWasm::EmitEntry() {
  Bind(&entry_label_);
  LoadAt(ExternalReference::address_of_regexp_stack_stack_pointer(isolate())
             .address());
  Set(kStackPointer);
  LoadAt(ExternalReference::address_of_regexp_stack_memory_top_address(
             isolate())
             .address());
  Get(kStackPointer);
  Op(kI32Sub);
  Set(kStackBase);
  Get(kInputEnd);
  Get(kInputLength);
  Op(kI32Sub);
  Set(kInputLength);
  CheckInterrupts();

  I32Const(0);
  Get(kInputLength);
  Op(kI32Sub);
  Tee(kPosition);
  for (int i = 0; i < char_size(); ++i) {
    Get(kStartIndex);
    Op(kI32Sub);
  }
  I32Const(char_size());
  Op(kI32Sub);
  Set(kStringStartMinusOne);
  // The character before the start, or a newline.
  I32Const('\n');
  Set(kCharacter);
  Get(kStartIndex);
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
    Get(kOutput);
    Get(RegisterLocal(i));
    Get(kInputLength);
    Op(kI32Add);
    if (mode() == UC16) {
      I32Const(1);
      Op(kI32ShrS);
    }
    Get(kStartIndex);
    Op(kI32Add);
    Store32(i * kIntSize);
  }
  if (!global()) {
    I32Const(SUCCESS);
    Set(kResult);
    GoTo(&exit_label_);
    return;
  }

  AddTo(kSuccesses, 1);
  // Is there room for another set of captures?
  AddTo(kOutputSize, -num_saved_registers_);
  Compare(kOutputSize, num_saved_registers_, kI32LtS);
  BranchIf(&exit_label_);
  AddTo(kOutput, num_saved_registers_ * kIntSize);
  LoadAt(ExternalReference::address_of_regexp_stack_memory_top_address(
             isolate())
             .address());
  Get(kStackBase);
  Op(kI32Sub);
  Set(kStackPointer);

  Label restart;
  if (global_with_zero_length_check()) {
    Get(kPosition);
    Get(RegisterLocal(0));
    Op(kI32Ne);
    BranchIf(&restart);
    // An empty match at the end is the last one.
    Get(kPosition);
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
    Compare(kBacktracks, backtrack_limit(), kI32Eq);
    If();
    if (can_fallback()) {
      I32Const(FALLBACK_TO_EXPERIMENTAL);
      Set(kResult);
      GoTo(&return_label_);
    } else {
      // Can't fallback, so we treat it as a failed match.
      Fail();
    }
    End();
  }
  Pop();
  Set(kTarget);
  Jump(kDispatch);

  Bind(&exit_label_);
  if (global()) {
    Get(kSuccesses);
    Set(kResult);
  }
  Bind(&return_label_);
  LoadAt(ExternalReference::address_of_regexp_stack_memory_top_address(
             isolate())
             .address());
  Get(kStackBase);
  Op(kI32Sub);
  Set(kStackPointer);
  StoreStackPointer();
  Get(kResult);
  Op(kReturn);
  blocks_[block_].end = code_.size();
  blocks_[block_].last_branch = branches_.size();
  block_ = -1;

  if (num_registers_ > kMaxRegisters) return {};
  uint32_t own = static_cast<uint32_t>(types_.size());
  types_.push_back(wasm_chunk::MakeType(Bytes(kParameterCount, kI32), {kI32}));
  std::vector<wasm_chunk::Function> functions(1);
  functions[0].type = own;
  functions[0].locals.assign(kTemp64 - kParameterCount, kI32);
  functions[0].locals.push_back(kI64);
  functions[0].locals.resize(kRegisterZero - kParameterCount + num_registers_,
                             kI32);
  functions[0].code = Layout(this).Run();
  Bytes module = wasm_chunk::BuildModule(types_, &functions);
  Address slot = wasm_chunk::Load(module, 1);
  if (slot == kNullAddress) return {};

  // Callers call a Code's entry as a C function. That of a builtin is a slot, so
  // this makes another one like that of the interpreter.
  IndirectHandle<Code> code = indirect_handle(
      isolate()->factory()->NewCodeObjectForEmbeddedBuiltin(
          BUILTIN_CODE(isolate(), RegExpInterpreterTrampoline), slot),
      isolate());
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
