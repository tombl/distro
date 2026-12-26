// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// The builtins that other targets write in assembly, for targets that get
// their builtins as C++. They follow src/builtins/arm/builtins-arm.cc.

#include "builtins-gen.h"

#include <cmath>
#include <initializer_list>

#include "src/api/api-arguments-inl.h"
#include "src/api/api.h"
#include "src/base/ieee754.h"
#include "src/builtins/builtins-inl.h"
#include "src/codegen/interface-descriptors-inl.h"
#include "src/codegen/macro-assembler-base.h"
#include "src/codegen/register-configuration.h"
#include "src/deoptimizer/deoptimizer.h"
#include "src/execution/frame-constants.h"
#include "src/execution/frames-inl.h"
#include "src/execution/isolate-inl.h"
#include "src/heap/heap-inl.h"
#include "src/heap/heap-write-barrier-inl.h"
#include "src/interpreter/bytecodes.h"
#include "src/interpreter/interpreter.h"
#include "src/numbers/conversions-inl.h"
#include "src/numbers/ieee754.h"
#include "src/numbers/math-random.h"
#include "src/objects/js-generator-inl.h"
#include "src/objects/objects-inl.h"
#include "src/objects/templates-inl.h"
#include "src/regexp/regexp-interpreter.h"
#include "src/regexp/experimental/experimental.h"
#include "src/runtime/runtime.h"
#include "src/sandbox/js-dispatch-table-inl.h"
#include "src/utils/ostreams.h"

using namespace v8::internal;
namespace base = v8::base;

namespace {


__thread u32 v8_exception;

Isolate* iso() { return Isolate::FromRootAddress(v8_root); }
ThreadLocalTop* top() { return iso()->thread_local_top(); }

u32 Field(u32 object, int offset) { return M(u32, object - 1 + offset); }
u32 LoadRoot(RootIndex i) {
  return M(u32, v8_root + IsolateData::root_slot_offset(i));
}
u32 LoadUndefined() { return LoadRoot(RootIndex::kUndefinedValue); }
bool IsSmiWord(u32 x) { return (x & 1) == 0; }
u32 SmiWord(i32 x) { return (u32)x << 1; }
i32 SmiValue(u32 x) { return (i32)x >> 1; }
u32 MapOf(u32 object) { return Field(object, HeapObject::kMapOffset); }
u32 TypeOf(u32 object) {
  return M(u16, MapOf(object) - 1 + Map::kInstanceTypeOffset);
}
u32 BitField(u32 object) {
  return M(u8, MapOf(object) - 1 + Map::kBitFieldOffset);
}

bool DebugHook(Isolate* isolate) {
  return *(const u8*)ExternalReference::debug_hook_on_function_call_address(
              isolate)
              .address() != 0;
}

void Push(u32 value) {
  v8_sp -= 4;
  M(u32, v8_sp) = value;
}
u32 Pop() {
  u32 value = M(u32, v8_sp);
  v8_sp += 4;
  return value;
}

// Frames whose stack only holds tagged values.
u32 Enter(StackFrame::Type type, const void* self) {
  Push((u32)self);
  Push(v8_fp);
  v8_fp = v8_sp;
  Push(StackFrame::TypeToMarker(type));
  return v8_fp;
}
void Leave(u32 fp) {
  v8_sp = fp + 8;
  v8_fp = M(u32, fp);
}

u32 CallRuntime(Runtime::FunctionId id, u32 context,
                std::initializer_list<u32> args) {
  u32 sp = v8_sp;
  for (u32 arg : args) Push(arg);
  u32 result = Builtins_CEntry_Return1_ArgvOnStack_NoBuiltinExit(
      (u32)Runtime::FunctionForId(id)->entry, args.size(), context);
  v8_sp = sp;
  return result;
}

[[noreturn]] __attribute__((noinline)) void Throw(
    Runtime::FunctionId id, u32 context, std::initializer_list<u32> args,
    const void* self) {
  Enter(StackFrame::INTERNAL, self);
  CallRuntime(id, context, args);
  v8_unreachable("Throw");
}

bool Overflows(u32 words) {
  u32 limit = (u32)iso()->stack_guard()->real_jslimit();
  return (i32)(v8_sp - limit) <= (i32)(words << 2);
}
void CheckStack(u32 words, u32 context, const void* self) {
  if (UNLIKELY(Overflows(words))) {
    Throw(Runtime::kThrowStackOverflow, context, {}, self);
  }
}

// --- C++ ---------------------------------------------------------------------

[[noreturn]] void ThrowUnwind() {
  Isolate* isolate = iso();
  v8_exception = (u32)isolate->UnwindAndFindHandler().ptr();
  isolate->thread_local_top()->c_entry_fp_ = 0;
  throw V8Unwind{};
}

struct ExitFrame {
  u32 entry_sp, caller_fp, fp;
  ExitFrame(StackFrame::Type type, const void* self, u32 context, int extra) {
    entry_sp = v8_sp;
    caller_fp = v8_fp;
    fp = Enter(type, self);
    v8_sp = (v8_sp - 4 * (extra + 2)) & ~7u;
    M(u32, fp + ExitFrameConstants::kSPOffset) = v8_sp;
    ThreadLocalTop* t = top();
    t->c_entry_fp_ = fp;
    t->context_ = UncheckedCast<Context>(Tagged<Object>(context));
  }
  void Exit() {
    top()->c_entry_fp_ = 0;
    v8_sp = entry_sp;
    v8_fp = caller_fp;
  }
};

template <typename R>
V8_INLINE_FN R CEntry(u32 argc, u32 argv, u32 function, u32 context,
                      StackFrame::Type type, const void* self) {
  ExitFrame frame(type, self, context, 0);
  R result = ((R(*)(u32, u32, u32))function)(argc, argv, (u32)iso());
  if (UNLIKELY((u32)result == LoadRoot(RootIndex::kException))) ThrowUnwind();
  frame.Exit();
  return result;
}

// --- JSEntry -----------------------------------------------------------------

template <typename F>
u32 JSEntry(u32 root, StackFrame::Type type, const void* self, F trampoline) {
  u32 saved_root = v8_root, saved_sp = v8_sp, saved_fp = v8_fp;
  v8_root = root;
  Isolate* isolate = iso();
  ThreadLocalTop* t = isolate->thread_local_top();
  v8_sp &= ~7u;
  u32 fp = Enter(type, self);
  Push(StackFrame::TypeToMarker(type));
  u32 c_entry_fp = (u32)t->c_entry_fp_;
  Push(c_entry_fp);
  Push(0);  // Fast C calls aren't in use.
  Push(0);
  t->c_entry_fp_ = 0;
  bool outermost = t->js_entry_sp_ == 0;
  if (outermost) t->js_entry_sp_ = fp;
  Push(outermost ? StackFrame::OUTERMOST_JSENTRY_FRAME
                 : StackFrame::INNER_JSENTRY_FRAME);
  Push(0);
  Push((u32)t->handler_);
  t->handler_ = v8_sp;
  NATIVE_FRAME(5120);
  u32 result;
  try {
    result = trampoline();
    t->handler_ = M(u32, t->handler_);
  } catch (V8Unwind&) {
    // The unwinder has already removed the handler.
    t->exception_ = Tagged<Object>(v8_exception);
    result = LoadRoot(RootIndex::kException);
  }
  if (outermost) t->js_entry_sp_ = 0;
  t->c_entry_fp_ = c_entry_fp;
  v8_root = saved_root;
  v8_sp = saved_sp;
  v8_fp = saved_fp;
  return result;
}

u32 CallAny(u32 target, u32 argc, u32 context);

u32 EntryTrampoline(bool construct, u32 new_target, u32 target, u32 receiver,
                    u32 argc, u32 argv, const void* self) {
  u32 context = (u32)top()->context_.ptr();
  u32 fp = Enter(StackFrame::INTERNAL, self);
  Push(target);
  if (UNLIKELY(Overflows(argc))) {
    CallRuntime(Runtime::kThrowStackOverflow, context, {});
  }
  for (u32 i = argc - 1; i-- > 0;) Push(M(u32, M(u32, argv + 4 * i)));
  Push(receiver);
  u32 result = construct
                   ? Builtins_Construct(target, new_target, argc, context)
                   : CallAny(target, argc, context);
  Leave(fp);
  return result;
}

// --- Calls -------------------------------------------------------------------

using JSCode = u32 (*)(u32 target, u32 new_target, u32 argc, u32 context);

V8_INLINE_FN JSCode CodeOf(u32 function) {
  u32 handle = Field(function, JSFunction::kDispatchHandleOffset);
  return (JSCode)iso()->js_dispatch_table().GetEntrypoint(
      JSDispatchHandle(handle));
}

// Leaves the stack as the function's code expects it, and returns that code.
// What a call needs besides JavaScript frames is native stack, and there may
// not be much of that. So calls end in tail calls wherever they can.
V8_INLINE_FN JSCode PrepareInvoke(u32 function, u32* new_target, u32 expected,
                                  u32 argc, u32 context, const void* self) {
  if (UNLIKELY(DebugHook(iso()))) {
    u32 receiver = M(u32, v8_sp);
    u32 fp = Enter(StackFrame::INTERNAL, self);
    Push(function);
    Push(*new_target);
    CallRuntime(Runtime::kDebugOnFunctionCall, context, {function, receiver});
    *new_target = Pop();
    function = Pop();
    Leave(fp);
  }
  if (expected > argc) {
    u32 missing = expected - argc;
    CheckStack(missing, context, self);
    u32 from = v8_sp;
    v8_sp -= 4 * missing;
    for (u32 i = 0; i < argc; ++i) {
      M(u32, v8_sp + 4 * i) = M(u32, from + 4 * i);
    }
    u32 undefined = LoadUndefined();
    for (u32 i = argc; i < expected; ++i) M(u32, v8_sp + 4 * i) = undefined;
  }
  return CodeOf(function);
}

V8_INLINE_FN u32 InvokeFunctionCode(u32 function, u32 new_target, u32 expected,
                                    u32 argc, u32 context, const void* self) {
  JSCode code =
      PrepareInvoke(function, &new_target, expected, argc, context, self);
  return code(function, new_target, argc, context);
}

u32 FormalCount(u32 function) {
  u32 sfi = Field(function, JSFunction::kSharedFunctionInfoOffset);
  return M(u16, sfi - 1 + SharedFunctionInfo::kFormalParameterCountOffset);
}

V8_INLINE_FN u32 InvokeWithNewTarget(u32 function, u32 new_target, u32 argc,
                        const void* self) {
  return InvokeFunctionCode(function, new_target, FormalCount(function), argc,
                            Field(function, JSFunction::kContextOffset), self);
}

u32 NativeContextSlot(u32 context, int index) {
  u32 map = MapOf(context);
  u32 native = Field(map, Map::kConstructorOrBackPointerOrNativeContextOffset);
  return Field(native, Context::OffsetOfElementAt(index));
}

template <ConvertReceiverMode mode>
V8_INLINE_FN u32 ConvertReceiver(u32 function, const void* self) {
  u32 sfi = Field(function, JSFunction::kSharedFunctionInfoOffset);
  u32 context = Field(function, JSFunction::kContextOffset);
  u32 flags = Field(sfi, SharedFunctionInfo::kFlagsOffset);
  if (!(flags & (SharedFunctionInfo::IsNativeBit::kMask |
                 SharedFunctionInfo::IsStrictBit::kMask))) {
    u32 receiver = M(u32, v8_sp);
    if (mode == ConvertReceiverMode::kNullOrUndefined ||
        (mode == ConvertReceiverMode::kAny &&
         (receiver == LoadUndefined() ||
          receiver == LoadRoot(RootIndex::kNullValue)))) {
      M(u32, v8_sp) =
          NativeContextSlot(context, Context::GLOBAL_PROXY_INDEX);
    } else if (IsSmiWord(receiver) ||
               TypeOf(receiver) < FIRST_JS_RECEIVER_TYPE) {
      u32 fp = Enter(StackFrame::INTERNAL, self);
      Push(function);
      Push(context);
      receiver = Builtins_ToObject(receiver, context);
      context = M(u32, fp - 12);
      function = M(u32, fp - 8);
      Leave(fp);
      M(u32, v8_sp) = receiver;
    }
  }
  return function;
}

template <ConvertReceiverMode mode>
V8_INLINE_FN u32 CallFunction(u32 function, u32 argc, const void* self) {
  function = ConvertReceiver<mode>(function, self);
  u32 context = Field(function, JSFunction::kContextOffset);
  return InvokeFunctionCode(function, LoadUndefined(), FormalCount(function), argc,
                            context, self);
}

template <ConvertReceiverMode mode>
V8_INLINE_FN u32 Call(u32 target, u32 argc, u32 context, const void* self) {
  if (!IsSmiWord(target)) {
    u32 type = TypeOf(target);
    if (LIKELY(type >= FIRST_CALLABLE_JS_FUNCTION_TYPE &&
               type <= LAST_CALLABLE_JS_FUNCTION_TYPE)) {
      return CallFunction<mode>(target, argc, self);
    }
    if (type == JS_BOUND_FUNCTION_TYPE) {
      return Builtins_CallBoundFunction(target, argc, context);
    }
    if (BitField(target) & Map::Bits1::IsCallableBit::kMask) {
      if (type == JS_PROXY_TYPE) {
        return Builtins_CallProxy(target, argc, context);
      }
      if (type == JS_WRAPPED_FUNCTION_TYPE) {
        return Builtins_CallWrappedFunction(target, argc, context);
      }
      if (type == JS_CLASS_CONSTRUCTOR_TYPE) {
        Throw(Runtime::kThrowConstructorNonCallableError, context, {target},
              self);
      }
      M(u32, v8_sp) = target;
      target =
          NativeContextSlot(context, Context::CALL_AS_FUNCTION_DELEGATE_INDEX);
      return CallFunction<ConvertReceiverMode::kNotNullOrUndefined>(
          target, argc, self);
    }
  }
  u32 fp = Enter(StackFrame::INTERNAL, self);
  u32 result =
      CallRuntime(Runtime::kThrowCalledNonCallable, context, {target});
  Leave(fp);
  return result;
}

u32 CallAny(u32 target, u32 argc, u32 context) {
  return v8_Call_ReceiverIsAny(target, argc, context, 0);
}

// `first` is the address of the first argument, and the others are below it.
void PushInterpreterArgs(u32 count, u32 first) {
  u32 last = first - 4 * (count - 1);
  for (u32 i = 0; i < count; ++i) Push(M(u32, last + 4 * i));
}

bool IsPlainFunction(u32 target) {
  if (IsSmiWord(target)) return false;
  u32 type = TypeOf(target);
  return type >= FIRST_CALLABLE_JS_FUNCTION_TYPE &&
         type <= LAST_CALLABLE_JS_FUNCTION_TYPE;
}

template <ConvertReceiverMode mode>
__attribute__((noinline)) u32 CallOther(u32 target, u32 argc, u32 context,
                                        const void* self) {
  return Call<mode>(target, argc, context, self);
}

void PushConstructArgs(u32 argc, u32 first, u32 context, const void* self) {
  CheckStack(argc, context, self);
  PushInterpreterArgs(argc - kJSArgcReceiverSlots, first);
}

// Makes room for `count` arguments after the ones that are there.
u32 ShiftArguments(u32 count, u32* argc) {
  u32 from = v8_sp;
  v8_sp -= 4 * count;
  for (u32 i = 0; i < *argc; ++i) {
    M(u32, v8_sp + 4 * i) = M(u32, from + 4 * i);
  }
  u32 space = v8_sp + 4 * *argc;
  *argc += count;
  return space;
}

void PushVarargs(u32* argc, u32 length, u32 list, u32 context,
                 const void* self) {
  CheckStack(length, context, self);
  u32 space = ShiftArguments(length, argc);
  u32 hole = LoadRoot(RootIndex::kTheHoleValue), undefined = LoadUndefined();
  for (u32 i = 0; i < length; ++i) {
    u32 value = Field(list, OFFSET_OF_DATA_START(FixedArray) + 4 * i);
    M(u32, space + 4 * i) = value == hole ? undefined : value;
  }
}

void ForwardVarargs(u32* argc, u32 start, u32 context, const void* self) {
  i32 count = M(u32, v8_fp + StandardFrameConstants::kArgCOffset) -
              kJSArgcReceiverSlots - start;
  if (count <= 0) return;
  CheckStack(count, context, self);
  u32 from = v8_fp + CommonFrameConstants::kFixedFrameSizeAboveFp + 4 +
             4 * start;
  u32 space = ShiftArguments(count, argc);
  for (i32 i = 0; i < count; ++i) {
    M(u32, space + 4 * i) = M(u32, from + 4 * i);
  }
}

void PushBoundArguments(u32 function, u32* argc, u32 context,
                        const void* self) {
  u32 list = Field(function, JSBoundFunction::kBoundArgumentsOffset);
  u32 count = SmiValue(Field(list, offsetof(FixedArray, length_)));
  if (count == 0) return;
  CheckStack(count, context, self);
  u32 receiver = Pop();
  for (u32 i = count; i-- > 0;) {
    Push(Field(list, OFFSET_OF_DATA_START(FixedArray) + 4 * i));
  }
  Push(receiver);
  *argc += count;
}

bool IsBoundFunction(u32 target) {
  return !IsSmiWord(target) && TypeOf(target) == JS_BOUND_FUNCTION_TYPE;
}
__attribute__((noinline)) u32 UnwrapBoundFunction(u32 function, u32 argc,
                                                  u32 context,
                                                  const void* self) {
  M(u32, v8_sp) = Field(function, JSBoundFunction::kBoundThisOffset);
  PushBoundArguments(function, &argc, context, self);
  return argc;
}

// --- Construct ---------------------------------------------------------------

bool IsDerived(u32 function) {
  u32 sfi = Field(function, JSFunction::kSharedFunctionInfoOffset);
  FunctionKind kind = SharedFunctionInfo::FunctionKindBits::decode(
      Field(sfi, SharedFunctionInfo::kFlagsOffset));
  return kind >= FunctionKind::kDefaultDerivedConstructor &&
         kind <= FunctionKind::kDerivedConstructor;
}

bool IsReceiver(u32 value) {
  return !IsSmiWord(value) && TypeOf(value) >= FIRST_JS_RECEIVER_TYPE;
}

void CopyArguments(u32 fp, u32 argc) {
  u32 from = fp + StandardFrameConstants::kCallerSPOffset + 4;
  for (u32 i = argc - 1; i-- > 0;) Push(M(u32, from + 4 * i));
}

u32 ConstructResult(u32 result, u32 receiver, u32 context) {
  if (IsReceiver(result)) return result;
  if (receiver == LoadRoot(RootIndex::kTheHoleValue)) {
    CallRuntime(Runtime::kThrowConstructorReturnedNonObject, context, {});
  }
  return receiver;
}

// --- The interpreter ---------------------------------------------------------

using Handler = u32 (*)(u32 accumulator, u32 offset, u32 array, u32 table);

// Returns whether the bytecode returns.
bool AdvanceBytecode(u32 array, u32* offset) {
  using namespace interpreter;
  u32 original = *offset;
  u32 bytecode = M(u8, array + *offset);
  const u8* sizes =
      (const u8*)ExternalReference::bytecode_size_table_address().address();
  if (bytecode <= 3) {
    int scale = bytecode & 1 ? 2 : 1;
    *offset += 1;
    bytecode = M(u8, array + *offset);
    sizes += scale * Bytecodes::kBytecodeCount;
  }
  if (Bytecodes::Returns((Bytecode)bytecode)) return true;
  if (bytecode == (u32)Bytecode::kJumpLoop) {
    *offset = original;
  } else {
    *offset += sizes[bytecode];
  }
  return false;
}

constexpr u32 kStart = BytecodeArray::kHeaderSize - kHeapObjectTag;

// Builds an interpreter frame, which v8_fp and v8_sp then describe.
__attribute__((noinline)) void EnterInterpreter(u32 closure, u32 new_target,
                                                u32 argc, u32 context,
                                                u32 array, const void* self) {
  u32 cell = Field(closure, JSFunction::kFeedbackCellOffset);
  u32 vector = Field(cell, FeedbackCell::kValueOffset);
  if (TypeOf(vector) != FEEDBACK_VECTOR_TYPE) {
    vector = LoadUndefined();
  } else {
    ++M(u32, vector - 1 + FeedbackVector::kInvocationCountOffset);
    M(u8, vector - 1 + FeedbackVector::kOsrStateOffset) &=
        ~FeedbackVector::OsrUrgencyBits::kMask;
  }

  Push((u32)self);
  Push(v8_fp);
  u32 fp = v8_fp = v8_sp;
  Push(context);
  Push(closure);
  Push(argc);
  Push(array);
  Push(SmiWord(kStart));
  Push(vector);
  u32 size = Field(array, BytecodeArray::kFrameSizeOffset);
  if (UNLIKELY(Overflows(size >> 2))) {
    CallRuntime(Runtime::kThrowStackOverflow, context, {});
  }
  u32 undefined = LoadUndefined();
  for (u32 i = 0; i < size; i += 4) Push(undefined);
  u32 sp = v8_sp;
  i32 incoming =
      Field(array, BytecodeArray::kIncomingNewTargetOrGeneratorRegisterOffset);
  if (incoming) M(u32, fp + 4 * incoming) = new_target;

  Isolate* isolate = iso();
  if (UNLIKELY(sp < isolate->stack_guard()->jslimit() ||
               !v8_native_stack_left())) {
    M(u32, fp + InterpreterFrameConstants::kBytecodeOffsetFromFp) =
        SmiWord(kStart + kFunctionEntryBytecodeOffset);
    CallRuntime(Runtime::kStackGuard, context, {});
    M(u32, fp + InterpreterFrameConstants::kBytecodeOffsetFromFp) =
        SmiWord(kStart);
  }
}

// Moves on to the handler of an exception, and returns the exception.
__attribute__((noinline)) u32 EnterHandler(u32 fp) {
  M(u32, fp + StandardFrameConstants::kContextOffset) =
      (u32)top()->pending_handler_context_.ptr();
  return v8_exception;
}

// An optimized loop takes over the frame of the interpreter that entered it.
// These get back to that interpreter: once the loop has finished its function,
// and when it has deoptimized and the function goes on in the interpreter.
struct V8Returned {
  u32 value;
};
struct V8Resumed {
  u32 value, offset;
};

// Every JavaScript call has one of these on the native stack, so it keeps what
// it can in the JavaScript frame.

V8_INLINE_FN u32 Interpret(u32 accumulator, u32 offset) {
  NATIVE_FRAME(100);
  u32 fp = v8_fp, sp = v8_sp;
  u32 table = (u32)iso()->interpreter()->dispatch_table_address();
  for (;;) {
    bool caught = false;
    u32 array = M(u32, fp + InterpreterFrameConstants::kBytecodeArrayFromFp);
    v8_sp = sp;
    v8_fp = fp;
    try {
      Handler handler = (Handler)M(u32, table + 4 * M(u8, array + offset));
      accumulator = handler(accumulator, offset, array, table);
    } catch (V8Unwind&) {
      if (!v8_handles(fp)) throw;
      caught = true;
    } catch (V8Returned& returned) {
      return returned.value;
    } catch (V8Resumed& resumed) {
      fp = v8_fp;
      sp = v8_sp;
      accumulator = resumed.value;
      offset = resumed.offset;
      continue;
    }
    if (caught) {
      // The unwinder has set the offset of the handler.
      accumulator = EnterHandler(fp);
      offset = SmiValue(
          M(u32, fp + InterpreterFrameConstants::kBytecodeOffsetFromFp));
      continue;
    }
    // Some handlers return here after a call.
    array = M(u32, fp + InterpreterFrameConstants::kBytecodeArrayFromFp);
    offset = SmiValue(
        M(u32, fp + InterpreterFrameConstants::kBytecodeOffsetFromFp));
    if (AdvanceBytecode(array, &offset)) break;
  }
  v8_fp = M(u32, fp);
  v8_sp = fp + 8;
  return accumulator;
}

u32 CompileLazy(u32 closure, u32 new_target, u32 argc, u32 context,
                const void* self) {
  u32 fp = Enter(StackFrame::INTERNAL, self);
  Push(closure);
  Push(new_target);
  u32 code = CallRuntime(Runtime::kCompileLazy, context, {closure});
  new_target = Pop();
  closure = Pop();
  Leave(fp);
  (void)code;
  return CodeOf(closure)(closure, new_target, argc, context);
}

// --- Deoptimization ----------------------------------------------------------

// A frame that the deoptimizer has built in place of an optimized one.
struct OutputFrame {
  TranslatedFrame::Kind kind;
  u32 fp, sp;
};

const void* IdentityOf(TranslatedFrame::Kind kind) {
  switch (kind) {
    case TranslatedFrame::kUnoptimizedFunction:
      return (const void*)&Builtins_InterpreterEntryTrampoline;
    case TranslatedFrame::kConstructCreateStub:
      return (const void*)&Builtins_JSConstructStubGeneric;
    case TranslatedFrame::kConstructInvokeStub:
      return (const void*)&Builtins_InterpreterPushArgsThenFastConstructFunction;
    default:
      return (const void*)&Builtins_ContinueToJavaScriptBuiltin;
  }
}

u32 ContinueToBuiltin(u32 fp, bool js, bool with_result, u32 result) {
  using FC = BuiltinContinuationFrameConstants;
  static_assert(FC::kFixedFrameSizeFromFp == 20);
  Builtin builtin = (Builtin)SmiValue(M(u32, fp - 20));
  const RegisterConfiguration* config = RegisterConfiguration::Default();
  u32 registers[Register::kNumRegisters] = {};
  for (int i = 0; i < config->num_allocatable_general_registers(); ++i) {
    registers[config->GetAllocatableGeneralCode(i)] = M(u32, fp - 24 - 4 * i);
  }
  u32 context = registers[kContextRegister.code()];
  v8_sp = fp + 8;
  v8_fp = M(u32, fp);
  const void* entry = v8_cpp_builtins[(int)builtin];
  if (js) {
    u32 argc = SmiValue(registers[kJavaScriptCallArgCountRegister.code()]);
    if (with_result) M(u32, fp + 8 + 4 * (argc - 1)) = result;
    return ((JSCode)entry)(
        registers[kJavaScriptCallTargetRegister.code()],
        registers[kJavaScriptCallNewTargetRegister.code()], argc, context);
  }
  if (with_result) M(u32, fp + 8) = result;
  CallInterfaceDescriptor d = Builtins::CallInterfaceDescriptorFor(builtin);
  auto a = [&](int i) { return registers[d.GetRegisterParameter(i).code()]; };
  switch (d.GetRegisterParameterCount()) {
    case 0: return ((u32(*)(u32))entry)(context);
    case 1: return ((u32(*)(u32, u32))entry)(a(0), context);
    case 2: return ((u32(*)(u32, u32, u32))entry)(a(0), a(1), context);
    case 3:
      return ((u32(*)(u32, u32, u32, u32))entry)(a(0), a(1), a(2), context);
    case 4:
      return ((u32(*)(u32, u32, u32, u32, u32))entry)(a(0), a(1), a(2), a(3),
                                                      context);
    case 5:
      return ((u32(*)(u32, u32, u32, u32, u32, u32))entry)(
          a(0), a(1), a(2), a(3), a(4), context);
  }
  v8_unreachable("ContinueToBuiltin");
}

// Carries on in `f`. Every frame but the first one gets the value that the
// frame below it returned.
u32 Resume(const OutputFrame& f, bool first, bool lazy, bool caught,
           bool replaced, u32 value) {
  bool with_result = !caught && (!first || lazy);
  switch (f.kind) {
    case TranslatedFrame::kUnoptimizedFunction: {
      if (caught) value = EnterHandler(f.fp);
      u32 array = M(u32, f.fp + InterpreterFrameConstants::kBytecodeArrayFromFp);
      u32 offset = SmiValue(
          M(u32, f.fp + InterpreterFrameConstants::kBytecodeOffsetFromFp));
      if (with_result && offset == kStart + kFunctionEntryBytecodeOffset) {
        // Deoptimized in the stack check on entry, before the first bytecode.
        offset = kStart;
      } else if (with_result && AdvanceBytecode(array, &offset)) {
        return value;
      }
      if (replaced) throw V8Resumed{value, offset};
      return Interpret(value, offset);
    }
    case TranslatedFrame::kConstructCreateStub:
      return ConstructResult(value, M(u32, f.fp - 24), M(u32, f.fp - 8));
    case TranslatedFrame::kConstructInvokeStub:
      return ConstructResult(value, M(u32, f.fp - 12), M(u32, f.fp - 8));
    case TranslatedFrame::kBuiltinContinuation:
      return ContinueToBuiltin(f.fp, false, with_result, value);
    case TranslatedFrame::kJavaScriptBuiltinContinuation:
    case TranslatedFrame::kJavaScriptBuiltinContinuationWithCatch:
      return ContinueToBuiltin(f.fp, true, with_result, value);
    default:
      v8_unreachable("Resume");
  }
}

// --- API callbacks -----------------------------------------------------------

// Runs `call` in the exit frame with a HandleScope around it.
template <typename F>
u32 CallApi(ExitFrame& frame, u32 context, u32 return_value_slot,
            bool intercepts, F call) {
  Isolate* isolate = iso();
  HandleScopeData* data = isolate->handle_scope_data();
  Address* next = data->next;
  Address* limit = data->limit;
  ++data->level;
  u32 intercepted = call(M(u8, v8_root + IsolateData::GetOffset(IsolateFieldId::kExecutionMode)) != 0);
  u32 result = intercepts && (intercepted & 1) ? intercepted
                                               : M(u32, return_value_slot);
  data->next = next;
  --data->level;
  if (data->limit != limit) {
    data->limit = limit;
    HandleScope::DeleteExtensions(isolate);
  }
  frame.Exit();
  if (UNLIKELY(isolate->thread_local_top()->exception_.ptr() !=
               LoadRoot(RootIndex::kTheHoleValue))) {
    return CallRuntime(Runtime::kPropagateException, context, {});
  }
  return result;
}

u32 CallApiCallback(u32 callback, u32 argc, u32 info, u32 context,
                    CallApiCallbackMode mode, const void* self) {
  using FC = ApiCallbackExitFrameConstants;
  u32 entry_sp = v8_sp;
  Push(info);
  Push(context);
  Push(LoadUndefined());
  Push((u32)iso());
  ExitFrame frame(StackFrame::API_CALLBACK_EXIT, self, context, 1);
  M(u32, frame.fp + FC::kFCIArgcOffset) = argc;
  u32 fci = frame.fp + FC::kFunctionCallbackInfoOffset;
  u32 result = CallApi(
      frame, context, frame.fp + FC::kReturnValueOffset, false,
      [&](bool checked) {
        using F = void (*)(u32);
        if (checked && mode != CallApiCallbackMode::kOptimizedNoProfiling) {
          (mode == CallApiCallbackMode::kGeneric
               ? (F)&InvokeFunctionCallbackGeneric
               : (F)&InvokeFunctionCallbackOptimized)(fci);
        } else {
          ((F)callback)(fci);
        }
        return 0u;
      });
  v8_sp = entry_sp;
  return result;
}

template <bool interceptor, bool setter>
u32 CallApiAccessor(u32 name, u32 callback, u32 context, const void* self) {
  using FC = ApiAccessorExitFrameConstants;
  using PCA = PropertyCallbackArguments;
  Push(callback);
  Push(LoadRoot(setter ? RootIndex::kTrueValue : RootIndex::kUndefinedValue));
  Push((u32)iso());
  ExitFrame frame(StackFrame::API_NAMED_ACCESSOR_EXIT, self, context, 1);
  M(u32, frame.fp + FC::kPropertyKeyOffset) = name;
  u32 info = frame.fp + FC::kPropertyCallbackInfoOffset;
  u32 function =
      Field(callback, setter        ? InterceptorInfo::kSetterOffset
                      : interceptor ? InterceptorInfo::kGetterOffset
                                    : AccessorInfo::kGetterOffset);
  static_assert(PCA::kPropertyKeyIndex == 0);
  return CallApi(
      frame, context, frame.fp + FC::kReturnValueOffset, interceptor,
      [&](bool checked) -> u32 {
        if constexpr (setter) {
          u32 value = info + PCA::kValueIndex * 4;
          using F = u32 (*)(u32, u32, u32);
          F f = checked ? (F)&InvokeNamedInterceptorSetterCallback
                        : (F)function;
          return f(info, value, info);
        } else if constexpr (interceptor) {
          using F = u32 (*)(u32, u32);
          F f = checked ? (F)&InvokeNamedInterceptorGetterCallback
                        : (F)function;
          return f(info, info);
        } else {
          using F = void (*)(u32, u32);
          F f = checked ? (F)&InvokeAccessorGetterCallback : (F)function;
          f(info, info);
          return 0;
        }
      });
}

}  // namespace

// --- What the generated code calls -------------------------------------------

void v8_unreachable(const char* name) {
  FATAL("unreachable code in builtin %s", name);
}
__asm__(
    ".globaltype __stack_pointer, i32\n"
    ".section .text.v8_native_sp,\"\",@\n"
    ".globl v8_get_native_sp\n"
    ".type v8_get_native_sp,@function\n"
    "v8_get_native_sp:\n"
    ".functype v8_get_native_sp () -> (i32)\n"
    "global.get __stack_pointer\n"
    "end_function\n"
    ".globl v8_set_native_sp\n"
    ".type v8_set_native_sp,@function\n"
    "v8_set_native_sp:\n"
    ".functype v8_set_native_sp (i32) -> ()\n"
    "local.get 0\n"
    "global.set __stack_pointer\n"
    "end_function\n");
bool v8_native_stack_left() {
  return GetCurrentStackPosition() > iso()->stack_guard()->climit();
}


// Replaces the optimized frame that v8_fp describes with the frames of the
// interpreter and the builtins that it stands for, and runs those. `r0` and
// `r1` are what the call returned if that is where the function stopped, or the
// exception.
u32 v8_deoptimize(u32 kind, u32 from, u32 r0, u32 r1) {
  NATIVE_FRAME(200);
  Isolate* isolate = iso();
  u32 fp = v8_fp, caller_fp = M(u32, fp);
  bool caught = kind == 3, lazy = kind != (u32)DeoptimizeKind::kEager;
  isolate->set_deoptimizer_lazy_throw(caught);
  Tagged<Code> code = isolate->heap()->FindCodeForInnerPointer(from);
  bool osr = !code->osr_offset().IsNone();
  int delta = 4 * code->stack_slots() -
              CommonFrameConstants::kFixedFrameSizeAboveFp;
  v8_sp = fp - delta;
  Deoptimizer* deoptimizer = Deoptimizer::New(
      M(u32, fp - 8), lazy ? DeoptimizeKind::kLazy : DeoptimizeKind::kEager,
      from, delta, isolate);
  FrameDescription* input = deoptimizer->input_frame();
  input->SetRegister(v8::internal::fp.code(), fp);
  input->SetRegister(kReturnRegister0.code(), r0);
  input->SetRegister(kReturnRegister1.code(), r1);
  for (u32 i = 0; i < input->GetFrameSize(); i += 4) {
    input->SetFrameSlot(i, M(u32, fp - delta + i));
  }
  Deoptimizer::ComputeOutputFrames(deoptimizer);

  int count = deoptimizer->output_count();
  base::SmallVector<OutputFrame, 8> frames;
  u32 sp = (u32)deoptimizer->caller_frame_top();
  for (int i = 0; i < count; ++i) {
    FrameDescription* f = deoptimizer->output_frame(i);
    sp -= f->GetFrameSize();
    for (u32 o = 0; o < f->GetFrameSize(); o += 4) {
      M(u32, sp + o) = f->GetFrameSlot(o);
    }
    TranslatedFrame::Kind k = deoptimizer->translated_state().frames()[i].kind();
    if (k == TranslatedFrame::kInlinedExtraArguments) continue;
    frames.push_back({k, (u32)f->GetFp(), sp});
    M(u32, f->GetFp() + 4) = (u32)IdentityOf(k);
  }
  v8_sp = sp;
  v8_fp = frames.back().fp;
  u32 internal = Enter(StackFrame::INTERNAL, (const void*)&Builtins_NotifyDeoptimized);
  CallRuntime(Runtime::kNotifyDeoptimized, 0, {});
  Leave(internal);
  u32 value = Pop();
  frames.back().sp += 4;

  bool first = true;
  int i = (int)frames.size() - 1;
  // The deoptimizer has already moved on to the handler of an exception.
  bool enter_handler = false;
  if (caught) lazy = false;
  for (;;) {
    v8_fp = frames[i].fp;
    v8_sp = frames[i].sp;
    bool unwound = false;
    try {
      value = Resume(frames[i], first, lazy, enter_handler, osr && i == 0,
                     value);
    } catch (V8Unwind&) {
      while (i >= 0 && !v8_handles(frames[i].fp)) --i;
      if (i < 0) throw;
      unwound = true;
    }
    first = false;
    enter_handler = unwound;
    if (unwound) continue;
    if (i-- == 0) break;
  }
  v8_fp = caller_fp;
  return value;
}

bool v8_handles(u32 fp) { return top()->pending_handler_fp_ == fp; }
u32 v8_take_exception() { return v8_exception; }
u32 v8_builtin_entry(u32 smi) {
  return (u32)iso()->builtin_entry_table()[SmiValue(smi)];
}
void v8_pointer_barrier(u32 object, u32 slot, u32 value) {
  if ((value & 1) == 0 || value == kClearedWeakValue.ptr()) return;
  WriteBarrier::ForValue(UncheckedCast<HeapObject>(Tagged<Object>(object)),
                         MaybeObjectSlot(slot),
                         Tagged<MaybeObject>(value), UPDATE_WRITE_BARRIER);
}
void v8_barrier(u32 object, u32 slot, u32 value) {
  v8_pointer_barrier(object, slot, value);
}
void v8_ephemeron_barrier(u32 object, u32 slot, u32 value) {
  if ((value & 1) == 0) return;
  WriteBarrier::ForEphemeronHashTable(
      Cast<EphemeronHashTable>(Tagged<Object>(object)), ObjectSlot(slot),
      Tagged<Object>(value), UPDATE_WRITE_BARRIER);
}
u32 v8_js_truncate_slow(f64 x) { return (u32)DoubleToInt32(x); }
f64 v8_f64_mod(f64 a, f64 b) { return Modulo(a, b); }
f64 v8_f64_pow(f64 a, f64 b) { return math::pow(a, b); }
f64 v8_f64_atan2(f64 a, f64 b) { return v8::base::ieee754::atan2(a, b); }
#define V(name, f) \
  f64 v8_f64_##name(f64 x) { return v8::base::ieee754::f(x); }
V(Log, log) V(Log2, log2) V(Log10, log10) V(Log1p, log1p) V(Expm1, expm1)
V(Exp, exp) V(Sin, sin) V(Cos, cos) V(Tan, tan) V(Asin, asin) V(Acos, acos)
V(Atan, atan) V(Sinh, sinh) V(Cosh, cosh) V(Tanh, tanh) V(Asinh, asinh)
V(Acosh, acosh) V(Atanh, atanh) V(Cbrt, cbrt)
#undef V

#include "src/builtins/cpp/hand-written-entries.h"
