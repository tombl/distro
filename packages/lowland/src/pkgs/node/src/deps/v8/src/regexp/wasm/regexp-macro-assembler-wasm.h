// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef V8_REGEXP_WASM_REGEXP_MACRO_ASSEMBLER_WASM_H_
#define V8_REGEXP_WASM_REGEXP_MACRO_ASSEMBLER_WASM_H_

#include <vector>

#include "src/codegen/label.h"
#include "src/codegen/wasm-chunk.h"
#include "src/regexp/regexp-macro-assembler.h"

namespace v8 {
namespace internal {

// Writes a regular expression as a WebAssembly function with the signature of
// native regexp code. See the implementation for how.
class RegExpMacroAssemblerWasm final : public NativeRegExpMacroAssembler {
 public:
  RegExpMacroAssemblerWasm(Isolate* isolate, Zone* zone, Mode mode,
                           int registers_to_save);
  ~RegExpMacroAssemblerWasm() override;

  void AdvanceCurrentPosition(int by) override;
  void AdvanceRegister(int reg, int by) override;
  void Backtrack() override;
  void Bind(Label* label) override;
  void CheckAtStart(int cp_offset, Label* on_at_start) override;
  void CheckBitInTable(Handle<ByteArray> table, Label* on_bit_set) override;
  void CheckCharacter(uint32_t c, Label* on_equal) override;
  void CheckCharacterAfterAnd(uint32_t c, uint32_t mask,
                              Label* on_equal) override;
  void CheckCharacterGT(base::uc16 limit, Label* on_greater) override;
  void CheckCharacterInRange(base::uc16 from, base::uc16 to,
                             Label* on_in_range) override;
  bool CheckCharacterInRangeArray(const ZoneList<CharacterRange>* ranges,
                                  Label* on_in_range) override {
    return false;
  }
  void CheckCharacterLT(base::uc16 limit, Label* on_less) override;
  void CheckCharacterNotInRange(base::uc16 from, base::uc16 to,
                                Label* on_not_in_range) override;
  bool CheckCharacterNotInRangeArray(const ZoneList<CharacterRange>* ranges,
                                     Label* on_not_in_range) override {
    return false;
  }
  void CheckFixedLengthLoop(Label* on_tos_equals_current_position) override;
  void CheckNotAtStart(int cp_offset, Label* on_not_at_start) override;
  void CheckNotBackReference(int start_reg, bool read_backward,
                             Label* on_no_match) override;
  void CheckNotBackReferenceIgnoreCase(int start_reg, bool read_backward,
                                       bool unicode,
                                       Label* on_no_match) override;
  void CheckNotCharacter(uint32_t c, Label* on_not_equal) override;
  void CheckNotCharacterAfterAnd(uint32_t c, uint32_t mask,
                                 Label* on_not_equal) override;
  void CheckNotCharacterAfterMinusAnd(base::uc16 c, base::uc16 minus,
                                      base::uc16 mask,
                                      Label* on_not_equal) override;
  void CheckPosition(int cp_offset, Label* on_outside_input) override;
  void CheckSpecialClassRanges(StandardCharacterSet type,
                               Label* on_no_match) override;
  void ClearRegisters(int reg_from, int reg_to) override;
  void Fail() override;
  // The Code, or null if it can't be loaded.
  DirectHandle<HeapObject> GetCode(DirectHandle<String> source,
                                   RegExpFlags flags) override;
  void GoTo(Label* label) override;
  void IfRegisterEqPos(int reg, Label* if_eq) override;
  void IfRegisterGE(int reg, int comparand, Label* if_ge) override;
  void IfRegisterLT(int reg, int comparand, Label* if_lt) override;
  IrregexpImplementation Implementation() override;
  void LoadCurrentCharacterUnchecked(int cp_offset,
                                     int character_count) override;
  MacroAssembler* masm() override { return nullptr; }
  void PopCurrentPosition() override;
  void PopRegister(int register_index) override;
  void PushBacktrack(Label* label) override;
  void PushCurrentPosition() override;
  void PushRegister(int register_index,
                    StackCheckFlag check_stack_limit) override;
  void ReadCurrentPositionFromRegister(int reg) override;
  void ReadStackPointerFromRegister(int reg) override;
  void RecordComment(std::string_view comment) override {}
  void SetCurrentPositionFromEnd(int by) override;
  void SetRegister(int register_index, int to) override;
  void SkipUntilBitInTable(int cp_offset, Handle<ByteArray> table,
                           Handle<ByteArray> nibble_table, int advance_by,
                           Label* on_match, Label* on_no_match) override;
  bool Succeed() override;
  void WriteCurrentPositionToRegister(int reg, int cp_offset) override;
  void WriteStackPointerToRegister(int reg) override;

 private:
  // The parameters are those of NativeRegExpMacroAssembler::Execute(). The
  // other locals up to kTemp64 are the registers of the machine code versions.
  enum Local : uint32_t {
    kSubject,
    kStartIndex,
    kInputLength,  // In bytes. The start of the input on entry.
    kInputEnd,
    kOutput,
    kOutputSize,
    kCallOrigin,
    kIsolate,
    kRegExpData,
    kParameterCount,
    kPosition = kParameterCount,  // From the end, in bytes, so negative.
    kCharacter,
    kStackPointer,         // The backtrack stack's.
    kStackBase,            // What that was on entry, as a distance from the top.
    kStringStartMinusOne,  // The position before the first character.
    kTarget,               // The index in targets_ to go on from.
    kResult,
    kSuccesses,
    kBacktracks,
    kTemp0,
    kTemp1,
    kTemp64,
    kRegisterZero
  };

  // The code is recorded as basic blocks, whose numbers are the positions of
  // their labels.
  struct Block {
    size_t start = 0, end = 0;
    size_t first_branch = 0, last_branch = 0;
    int target = -1;  // Its index in targets_.
    bool is_bound = false;
  };
  static constexpr int kDispatch = -1;
  struct Branch {
    size_t position;
    int to;  // A block, or kDispatch.
    bool is_conditional;
    int nesting;  // The number of open ifs around it.
  };
  class Layout;

  void Op(uint8_t op) { code_.push_back(op); }
  void U32(uint32_t value) { wasm_chunk::AppendU32(&code_, value); }
  void I32Const(int32_t value);
  void I64Const(int64_t value);
  void Get(uint32_t local);
  void Set(uint32_t local);
  void Tee(uint32_t local);
  void AddTo(uint32_t local, int by);
  void Load32(uint32_t offset = 0);
  void Store32(uint32_t offset = 0);
  void LoadAt(Address address);
  void If();
  void End();
  template <typename R, typename... Args>
  void Call(R (*function)(Args...));

  int NewBlock();
  int BlockOf(Label* label);
  void AddTarget(int block);
  // Take the condition from the wasm stack. A null label backtracks.
  void BranchIf(Label* to);
  void BranchIfNot(Label* to);
  void Jump(int block);

  uint32_t RegisterLocal(int reg);
  void Compare(uint32_t local, int32_t constant, uint8_t op);
  void Push(uint32_t local);
  void CheckStackLimit();
  void Pop();
  void StoreStackPointer();
  void CheckInterrupts();
  void EmitEntry();
  void EmitSuccess();
  void CheckNotBackReference(int start_reg, bool read_backward,
                             int (*compare)(Address, Address, size_t, Isolate*),
                             Label* on_no_match);

  wasm_chunk::Bytes code_;
  std::vector<wasm_chunk::Bytes> types_;
  std::vector<Block> blocks_;
  std::vector<Branch> branches_;
  std::vector<int> targets_;  // The blocks that kTarget can name.
  int block_ = -1;            // The one being written, if it can be reached.
  int nesting_ = 0;
  int num_registers_;
  const int num_saved_registers_;

  Label entry_label_;
  Label restart_label_;
  Label start_label_;
  Label success_label_;
  Label backtrack_label_;
  Label exit_label_;
  Label return_label_;
};

}  // namespace internal
}  // namespace v8

#endif  // V8_REGEXP_WASM_REGEXP_MACRO_ASSEMBLER_WASM_H_
