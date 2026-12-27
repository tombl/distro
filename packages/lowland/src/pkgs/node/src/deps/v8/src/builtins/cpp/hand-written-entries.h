// The entry points of src/builtins/cpp/hand-written.cc.

#define JS_PARAMS u32 target, u32 new_target, u32 argc, u32 context
#define SELF(name) (const void*)&Builtins_##name

// --- C++ ---------------------------------------------------------------------

// These have no descriptor of their own: see Linkage::GetRuntimeCallDescriptor.
u32 Builtins_CEntry_Return1_ArgvOnStack_NoBuiltinExit(u32 function, u32 argc,
                                                      u32 context) {
  return CEntry<u32>(argc, v8_sp + 4 * argc - 4, function, context,
                     StackFrame::EXIT,
                     SELF(CEntry_Return1_ArgvOnStack_NoBuiltinExit));
}
u64 Builtins_CEntry_Return2_ArgvOnStack_NoBuiltinExit(u32 function, u32 argc,
                                                      u32 context) {
  return CEntry<u64>(argc, v8_sp + 4 * argc - 4, function, context,
                     StackFrame::EXIT,
                     SELF(CEntry_Return2_ArgvOnStack_NoBuiltinExit));
}
u32 Builtins_CEntry_Return1_ArgvOnStack_BuiltinExit(u32 argc, u32 function,
                                                    u32 context) {
  return CEntry<u32>(argc, v8_sp + 4 * argc - 4, function, context,
                     StackFrame::BUILTIN_EXIT,
                     SELF(CEntry_Return1_ArgvOnStack_BuiltinExit));
}
u32 Builtins_CEntry_Return1_ArgvInRegister_NoBuiltinExit(u32 argc, u32 argv,
                                                         u32 function,
                                                         u32 context) {
  return CEntry<u32>(argc, argv, function, context, StackFrame::EXIT,
                     SELF(CEntry_Return1_ArgvInRegister_NoBuiltinExit));
}
u64 Builtins_CEntry_Return2_ArgvInRegister_NoBuiltinExit(u32 argc, u32 argv,
                                                         u32 function,
                                                         u32 context) {
  return CEntry<u64>(argc, argv, function, context, StackFrame::EXIT,
                     SELF(CEntry_Return2_ArgvInRegister_NoBuiltinExit));
}

// --- JSEntry -----------------------------------------------------------------

u32 Builtins_JSEntry(u32 root, u32 new_target, u32 target, u32 receiver,
                     u32 argc, u32 argv) {
  return JSEntry(root, StackFrame::ENTRY, SELF(JSEntry), [&] {
    return Builtins_JSEntryTrampoline(root, new_target, target, receiver, argc,
                                      argv);
  });
}
u32 Builtins_JSConstructEntry(u32 root, u32 new_target, u32 target,
                              u32 receiver, u32 argc, u32 argv) {
  return JSEntry(root, StackFrame::CONSTRUCT_ENTRY, SELF(JSConstructEntry),
                 [&] {
                   return Builtins_JSConstructEntryTrampoline(
                       root, new_target, target, receiver, argc, argv);
                 });
}
u32 Builtins_JSRunMicrotasksEntry(u32 root, u32 queue) {
  return JSEntry(root, StackFrame::ENTRY, SELF(JSRunMicrotasksEntry), [&] {
    return Builtins_RunMicrotasksTrampoline(root, queue);
  });
}
u32 Builtins_JSEntryTrampoline(u32 root, u32 new_target, u32 target,
                               u32 receiver, u32 argc, u32 argv) {
  return EntryTrampoline(false, new_target, target, receiver, argc, argv,
                         SELF(JSEntryTrampoline));
}
u32 Builtins_JSConstructEntryTrampoline(u32 root, u32 new_target, u32 target,
                                        u32 receiver, u32 argc, u32 argv) {
  return EntryTrampoline(true, new_target, target, receiver, argc, argv,
                         SELF(JSConstructEntryTrampoline));
}
u32 Builtins_RunMicrotasksTrampoline(u32 root, u32 queue) {
  return Builtins_RunMicrotasks(queue, (u32)top()->context_.ptr());
}

// --- Calls -------------------------------------------------------------------

#define CALLS(suffix)                                                       \
  u32 Builtins_Call_ReceiverIs##suffix(u32 target, u32 argc, u32 context) { \
    return Call<ConvertReceiverMode::k##suffix>(                            \
        target, argc, context, SELF(Call_ReceiverIs##suffix));              \
  }                                                                         \
  u32 Builtins_CallFunction_ReceiverIs##suffix(u32 target, u32 argc,        \
                                               u32 context) {               \
    return CallFunction<ConvertReceiverMode::k##suffix>(                    \
        target, argc, SELF(CallFunction_ReceiverIs##suffix));               \
  }
CALLS(NullOrUndefined)
CALLS(NotNullOrUndefined)
CALLS(Any)
#undef CALLS

// These have the type of a bytecode handler, which tail calls need.
#define TAIL_CALLS(suffix)                                                   \
  u32 v8_Call_ReceiverIs##suffix(u32 function, u32 argc, u32 context, u32) { \
    TAIL_CALL(ConvertReceiverMode::k##suffix)                                \
  }
#define TAIL_CALL(mode)                                                      \
  const void* self = SELF(Call_ReceiverIsAny);                               \
  if (UNLIKELY(IsBoundFunction(function))) {                                 \
    argc = UnwrapBoundFunction(function, argc, context, self);               \
    function = Field(function, JSBoundFunction::kBoundTargetFunctionOffset); \
    /* The receiver is the bound one now, which can be anything. */          \
    MUSTTAIL return v8_Call_ReceiverIsAny(function, argc, context, 0);       \
  }                                                                          \
  if (LIKELY(IsPlainFunction(function))) {                                   \
    function = ConvertReceiver<mode>(function, self);                        \
    context = Field(function, JSFunction::kContextOffset);                   \
    u32 new_target = LoadUndefined();                                        \
    u32 expected = FormalCount(function);                                    \
    JSCode code = PrepareInvoke(&function, &new_target, expected, argc,      \
                                &context, self);                             \
    MUSTTAIL return code(function, new_target, argc, context);               \
  }                                                                          \
  return CallOther<mode>(function, argc, context, self);
TAIL_CALLS(NullOrUndefined)
TAIL_CALLS(NotNullOrUndefined)
TAIL_CALLS(Any)
#undef TAIL_CALL
#undef TAIL_CALLS

u32 Builtins_CallBoundFunction(u32 target, u32 argc, u32 context) {
  M(u32, v8_sp) = Field(target, JSBoundFunction::kBoundThisOffset);
  PushBoundArguments(target, &argc, context, SELF(CallBoundFunction));
  return v8_Call_ReceiverIsAny(
      Field(target, JSBoundFunction::kBoundTargetFunctionOffset), argc,
      context, 0);
}
u32 Builtins_CallVarargs(u32 target, u32 argc, u32 length, u32 list,
                         u32 context) {
  PushVarargs(&argc, length, list, context, SELF(CallVarargs));
  return v8_Call_ReceiverIsAny(target, argc, context, 0);
}
u32 Builtins_CallForwardVarargs(u32 target, u32 argc, u32 start,
                                u32 context) {
  ForwardVarargs(&argc, start, context, SELF(CallForwardVarargs));
  return v8_Call_ReceiverIsAny(target, argc, context, 0);
}
u32 Builtins_CallFunctionForwardVarargs(u32 target, u32 argc, u32 start,
                                        u32 context) {
  ForwardVarargs(&argc, start, context, SELF(CallFunctionForwardVarargs));
  return Builtins_CallFunction_ReceiverIsAny(target, argc, context);
}

#define PUSH_ARGS(name, mode)                                                \
  u32 Builtins_##name(u32 argc, u32 first, u32 function, u32 context) {      \
    constexpr bool implicit =                                                \
        ConvertReceiverMode::k##mode == ConvertReceiverMode::kNullOrUndefined; \
    u32 count = implicit ? argc - kJSArgcReceiverSlots : argc;               \
    CheckStack(count, context, SELF(name));                                  \
    PushInterpreterArgs(count, first);                                       \
    if (implicit) Push(LoadUndefined());                                     \
    MUSTTAIL return v8_Call_ReceiverIs##mode(function, argc, context, 0);    \
  }
PUSH_ARGS(InterpreterPushArgsThenCall, Any)
PUSH_ARGS(InterpreterPushUndefinedAndArgsThenCall, NullOrUndefined)
#undef PUSH_ARGS

u32 Builtins_InterpreterPushArgsThenCallWithFinalSpread(u32 argc, u32 first,
                                                        u32 function,
                                                        u32 context) {
  --argc;
  CheckStack(argc, context, SELF(InterpreterPushArgsThenCallWithFinalSpread));
  PushInterpreterArgs(argc, first);
  u32 spread = M(u32, first - 4 * argc);
  return Builtins_CallWithSpread(function, argc, spread, context);
}

namespace {
u32 Argument(u32 argc, u32 i) {
  return argc > i ? M(u32, v8_sp + 4 * i) : LoadUndefined();
}
void DropArguments(u32 argc, u32 receiver) {
  v8_sp += 4 * argc;
  Push(receiver);
}
void CheckCallable(u32 target, RootIndex caller, u32 context,
                   const void* self) {
  if (!IsSmiWord(target) &&
      BitField(target) & Map::Bits1::IsCallableBit::kMask) {
    return;
  }
  Throw(Runtime::kThrowTargetNonFunction, context, {target, LoadRoot(caller)},
        self);
}
}  // namespace

u32 Builtins_FunctionPrototypeApply(JS_PARAMS) {
  u32 receiver = M(u32, v8_sp);
  u32 self = Argument(argc, 1), list = Argument(argc, 2);
  DropArguments(argc, self);
  if (list == LoadRoot(RootIndex::kNullValue) || list == LoadUndefined()) {
    CheckCallable(receiver, RootIndex::kFunction_prototype_apply_string,
                  context, SELF(FunctionPrototypeApply));
    return v8_Call_ReceiverIsAny(receiver, 1, context, 0);
  }
  return Builtins_CallWithArrayLike(receiver, list, context);
}
u32 Builtins_FunctionPrototypeCall(JS_PARAMS) {
  u32 function = Pop();
  if (argc == 1) {
    Push(LoadUndefined());
    ++argc;
  }
  CheckCallable(function, RootIndex::kFunction_prototype_call_string, context,
                SELF(FunctionPrototypeCall));
  return v8_Call_ReceiverIsAny(function, argc - 1, context, 0);
}
u32 Builtins_ReflectApply(JS_PARAMS) {
  u32 function = Argument(argc, 1), self = Argument(argc, 2),
      list = Argument(argc, 3);
  DropArguments(argc, self);
  return Builtins_CallWithArrayLike(function, list, context);
}
u32 Builtins_ReflectConstruct(JS_PARAMS) {
  u32 function = Argument(argc, 1), list = Argument(argc, 2);
  u32 other = argc > 3 ? Argument(argc, 3) : function;
  DropArguments(argc, LoadUndefined());
  return Builtins_ConstructWithArrayLike(function, other, list, context);
}

// --- Construct ---------------------------------------------------------------

u32 Builtins_ConstructedNonConstructable(JS_PARAMS) {
  Throw(Runtime::kThrowConstructedNonConstructable, context, {target},
        SELF(ConstructedNonConstructable));
}
u32 Builtins_Construct(JS_PARAMS) {
  if (!IsSmiWord(target) &&
      BitField(target) & Map::Bits1::IsConstructorBit::kMask) {
    u32 type = TypeOf(target);
    if (type >= FIRST_JS_FUNCTION_TYPE && type <= LAST_JS_FUNCTION_TYPE) {
      return Builtins_ConstructFunction(target, new_target, argc, context);
    }
    if (type == JS_BOUND_FUNCTION_TYPE) {
      return Builtins_ConstructBoundFunction(target, new_target, argc,
                                             context);
    }
    if (type == JS_PROXY_TYPE) {
      return Builtins_ConstructProxy(target, new_target, argc, context);
    }
    M(u32, v8_sp) = target;
    target =
        NativeContextSlot(context, Context::CALL_AS_CONSTRUCTOR_DELEGATE_INDEX);
    return Builtins_CallFunction_ReceiverIsAny(target, argc, context);
  }
  return Builtins_ConstructedNonConstructable(target, new_target, argc,
                                              context);
}
u32 Builtins_ConstructFunction(JS_PARAMS) {
  u32 sfi = Field(target, JSFunction::kSharedFunctionInfoOffset);
  if (Field(sfi, SharedFunctionInfo::kFlagsOffset) &
      SharedFunctionInfo::ConstructAsBuiltinBit::kMask) {
    return Builtins_JSBuiltinsConstructStub(target, new_target, argc, context);
  }
  return Builtins_JSConstructStubGeneric(target, new_target, argc, context);
}
u32 Builtins_ConstructBoundFunction(JS_PARAMS) {
  PushBoundArguments(target, &argc, context, SELF(ConstructBoundFunction));
  u32 bound = Field(target, JSBoundFunction::kBoundTargetFunctionOffset);
  if (target == new_target) new_target = bound;
  return Builtins_Construct(bound, new_target, argc, context);
}
u32 Builtins_JSBuiltinsConstructStub(JS_PARAMS) {
  const void* self = SELF(JSBuiltinsConstructStub);
  CheckStack(argc, context, self);
  u32 fp = Enter(StackFrame::CONSTRUCT, self);
  Push(context);
  Push(argc);
  CopyArguments(fp, argc);
  Push(LoadRoot(RootIndex::kTheHoleValue));
  u32 result = InvokeWithNewTarget(target, new_target, argc, self);
  Leave(fp);
  return result;
}
u32 Builtins_JSConstructStubGeneric(JS_PARAMS) {
  const void* self = SELF(JSConstructStubGeneric);
  u32 fp = Enter(StackFrame::CONSTRUCT, self);
  Push(context);
  Push(argc);
  Push(target);
  Push(LoadRoot(RootIndex::kTheHoleValue));
  Push(new_target);
  u32 receiver = LoadRoot(RootIndex::kTheHoleValue);
  if (!IsDerived(target)) {
    receiver = Builtins_FastNewObject(target, new_target, context);
    v8_sp = fp + ConstructFrameConstants::kNewTargetOrImplicitReceiverOffset;
    v8_fp = fp;
    context = M(u32, fp + ConstructFrameConstants::kContextOffset);
  }
  new_target = Pop();
  Push(receiver);
  target = M(u32, fp + ConstructFrameConstants::kConstructorOffset);
  if (UNLIKELY(Overflows(argc))) {
    CallRuntime(Runtime::kThrowStackOverflow, context, {});
  }
  u32 sp = v8_sp;
  CopyArguments(fp, argc);
  Push(receiver);
  u32 result = InvokeWithNewTarget(target, new_target, argc, self);
  v8_sp = sp;
  v8_fp = fp;
  result = ConstructResult(
      result, M(u32, sp), M(u32, fp + ConstructFrameConstants::kContextOffset));
  Leave(fp);
  return result;
}
u32 Builtins_ConstructVarargs(u32 target, u32 new_target, u32 argc, u32 length,
                              u32 list, u32 context) {
  PushVarargs(&argc, length, list, context, SELF(ConstructVarargs));
  return Builtins_Construct(target, new_target, argc, context);
}

namespace {
void CheckNewTarget(u32 new_target, u32 context, const void* self) {
  if (IsSmiWord(new_target) ||
      !(BitField(new_target) & Map::Bits1::IsConstructorBit::kMask)) {
    Throw(Runtime::kThrowNotConstructor, context, {new_target}, self);
  }
}
}  // namespace

u32 Builtins_ConstructForwardVarargs(u32 target, u32 new_target, u32 argc,
                                     u32 start, u32 context) {
  CheckNewTarget(new_target, context, SELF(ConstructForwardVarargs));
  ForwardVarargs(&argc, start, context, SELF(ConstructForwardVarargs));
  return Builtins_Construct(target, new_target, argc, context);
}
u32 Builtins_ConstructFunctionForwardVarargs(u32 target, u32 new_target,
                                             u32 argc, u32 start,
                                             u32 context) {
  CheckNewTarget(new_target, context, SELF(ConstructFunctionForwardVarargs));
  ForwardVarargs(&argc, start, context, SELF(ConstructFunctionForwardVarargs));
  return Builtins_ConstructFunction(target, new_target, argc, context);
}

namespace {
u32 ConstructForwardAllArgs(u32 fp, u32 target, u32 new_target, u32 context,
                            const void* self) {
  u32 argc = M(u32, fp + StandardFrameConstants::kArgCOffset);
  CheckStack(argc, context, self);
  CopyArguments(fp, argc);
  Push(0);
  return Builtins_Construct(target, new_target, argc, context);
}
}  // namespace

u32 Builtins_ConstructForwardAllArgs(u32 target, u32 new_target, u32 context) {
  return ConstructForwardAllArgs(v8_fp, target, new_target, context,
                                 SELF(ConstructForwardAllArgs));
}
u32 Builtins_InterpreterForwardAllArgsThenConstruct(u32 target, u32 new_target,
                                                    u32 context) {
  // The caller is the handler, and its parent the interpreted frame.
  return ConstructForwardAllArgs(M(u32, v8_fp), target, new_target, context,
                                 SELF(InterpreterForwardAllArgsThenConstruct));
}

#define PUSH_CONSTRUCT(name, body)                                            \
  u32 Builtins_##name(u32 argc, u32 first, u32 target, u32 new_target,        \
                      u32 feedback, u32 context) {                            \
    const void* self = SELF(name);                                            \
    body                                                                      \
  }
PUSH_CONSTRUCT(InterpreterPushArgsThenConstruct, {
  PushConstructArgs(argc, first, context, self);
  Push(0);
  return Builtins_Construct(target, new_target, argc, context);
})
PUSH_CONSTRUCT(InterpreterPushArgsThenConstructArrayFunction, {
  PushConstructArgs(argc, first, context, self);
  Push(0);
  return Builtins_ArrayConstructorImpl(target, new_target, argc, feedback,
                                       context);
})
PUSH_CONSTRUCT(InterpreterPushArgsThenConstructWithFinalSpread, {
  --argc;
  PushConstructArgs(argc, first, context, self);
  Push(0);
  u32 spread = M(u32, first - 4 * (argc - 1));
  return Builtins_ConstructWithSpread(target, new_target, argc, spread,
                                      context);
})
PUSH_CONSTRUCT(InterpreterPushArgsThenFastConstructFunction, {
  if (!(BitField(target) & Map::Bits1::IsConstructorBit::kMask)) {
    return Builtins_ConstructedNonConstructable(target, new_target, argc,
                                                context);
  }
  CheckStack(argc, context, self);
  u32 fp = Enter(StackFrame::FAST_CONSTRUCT, self);
  Push(context);
  Push(LoadRoot(RootIndex::kTheHoleValue));
  PushInterpreterArgs(argc - 1, first);
  Push(LoadRoot(RootIndex::kTheHoleValue));
  u32 sfi = Field(target, JSFunction::kSharedFunctionInfoOffset);
  bool as_builtin = Field(sfi, SharedFunctionInfo::kFlagsOffset) &
                    SharedFunctionInfo::ConstructAsBuiltinBit::kMask;
  if (!as_builtin && !IsDerived(target)) {
    u32 sp = v8_sp;
    Push(target);
    Push(new_target);
    u32 receiver = Builtins_FastNewObject(target, new_target, context);
    target = M(u32, sp - 4);
    new_target = M(u32, sp - 8);
    v8_sp = sp;
    v8_fp = fp;
    M(u32, sp) = receiver;
    M(u32, fp + FastConstructFrameConstants::kImplicitReceiverOffset) =
        receiver;
  }
  u32 result = InvokeWithNewTarget(target, new_target, argc, self);
  if (!as_builtin) {
    v8_sp = fp + FastConstructFrameConstants::kImplicitReceiverOffset;
    v8_fp = fp;
    result = ConstructResult(
        result, M(u32, v8_sp),
        M(u32, fp + FastConstructFrameConstants::kContextOffset));
  }
  Leave(fp);
  return result;
})
#undef PUSH_CONSTRUCT

// --- The interpreter ---------------------------------------------------------

namespace {
V8_INLINE_FN u32 InterpreterEntry(JS_PARAMS, const void* self) {
  u32 sfi = Field(target, JSFunction::kSharedFunctionInfoOffset);
  M(u16, sfi - 1 + SharedFunctionInfo::kAgeOffset) = 0;
  u32 data = Field(sfi, SharedFunctionInfo::kTrustedFunctionDataOffset);
  u32 type = IsSmiWord(data) ? 0 : TypeOf(data);
  if (type == INTERPRETER_DATA_TYPE) {
    data = (u32)UncheckedCast<InterpreterData>(Tagged<Object>(data))
               ->bytecode_array()
               .ptr();
  } else if (type != BYTECODE_ARRAY_TYPE) {
    return Builtins_CompileLazy(target, new_target, argc, context);
  }
  EnterInterpreter(target, new_target, argc, context, data, self);
  return Interpret(LoadUndefined(), kStart);
}
}  // namespace

u32 Builtins_InterpreterEntryTrampoline(JS_PARAMS) {
  return InterpreterEntry(target, new_target, argc, context,
                          SELF(InterpreterEntryTrampoline));
}
u32 Builtins_InterpreterEntryTrampolineForProfiling(JS_PARAMS) {
  return InterpreterEntry(target, new_target, argc, context,
                          SELF(InterpreterEntryTrampolineForProfiling));
}

u32 Builtins_ResumeGeneratorTrampoline(u32 value, u32 generator, u32 context) {
  const void* self = SELF(ResumeGeneratorTrampoline);
  u32 slot = generator - 1 + JSGeneratorObject::kInputOrDebugPosOffset;
  M(u32, slot) = value;
  v8_barrier(generator, slot, value);
  u32 function = Field(generator, JSGeneratorObject::kFunctionOffset);
  context = Field(function, JSFunction::kContextOffset);
  Isolate* isolate = iso();
  bool stepping = DebugHook(isolate);
  bool suspended = (u32)*reinterpret_cast<Address*>(
                       isolate->debug()->suspended_generator_address()) ==
                   generator;
  if (UNLIKELY(stepping || suspended)) {
    u32 fp = Enter(StackFrame::INTERNAL, self);
    Push(generator);
    if (stepping) {
      CallRuntime(Runtime::kDebugOnFunctionCall, context,
                  {function, LoadRoot(RootIndex::kTheHoleValue)});
    } else {
      CallRuntime(Runtime::kDebugPrepareStepInSuspendedGenerator, context, {});
    }
    generator = Pop();
    Leave(fp);
    function = Field(generator, JSGeneratorObject::kFunctionOffset);
    context = Field(function, JSFunction::kContextOffset);
  }
  u32 argc = FormalCount(function);
  CheckStack(argc, context, self);
  u32 list = Field(generator, JSGeneratorObject::kParametersAndRegistersOffset);
  for (u32 i = argc - 1; i-- > 0;) {
    Push(Field(list, OFFSET_OF_DATA_START(FixedArray) + 4 * i));
  }
  Push(Field(generator, JSGeneratorObject::kReceiverOffset));
  return CodeOf(function)(function, generator, argc, context);
}

// --- API callbacks and regular expressions -----------------------------------

u32 Builtins_CallApiCallbackGeneric(u32 argc, u32 script_context, u32 info,
                                    u32 context) {
  top()->topmost_script_having_context_ = UncheckedCast<Context>(Tagged<Object>(script_context));
  u32 callback = Field(info, FunctionTemplateInfo::kCallbackOffset);
  return CallApiCallback(callback, argc, info, context,
                         CallApiCallbackMode::kGeneric,
                         SELF(CallApiCallbackGeneric));
}
#define OPTIMIZED(name, mode)                                                \
  u32 Builtins_##name(u32 callback, u32 argc, u32 info, u32 context) {       \
    top()->topmost_script_having_context_ = UncheckedCast<Context>(Tagged<Object>(context));        \
    return CallApiCallback(callback, argc, info, context,                    \
                           CallApiCallbackMode::mode, SELF(name));           \
  }
OPTIMIZED(CallApiCallbackOptimized, kOptimized)
OPTIMIZED(CallApiCallbackOptimizedNoProfiling, kOptimizedNoProfiling)
#undef OPTIMIZED

u32 Builtins_CallApiGetter(u32 name, u32 callback, u32 context) {
  return CallApiAccessor<false, false>(name, callback, context,
                                       SELF(CallApiGetter));
}
u32 Builtins_CallNamedInterceptorGetter(u32 name, u32 callback, u32 context) {
  return CallApiAccessor<true, false>(name, callback, context,
                                      SELF(CallNamedInterceptorGetter));
}
u32 Builtins_CallNamedInterceptorSetter(u32 name, u32 callback, u32 context) {
  return CallApiAccessor<true, true>(name, callback, context,
                                     SELF(CallNamedInterceptorSetter));
}

#define REGEXP(name, Class)                                                   \
  u32 Builtins_##name(u32 a, u32 b, u32 c, u32 d, u32 e, u32 f, u32 g, u32 h, \
                      u32 i) {                                                \
    return Class::MatchForCallFromJs(a, b, c, d, (int*)e, f,                  \
                                     (RegExp::CallOrigin)g, (Isolate*)h, i);  \
  }
REGEXP(RegExpInterpreterTrampoline, IrregexpInterpreter)
REGEXP(RegExpExperimentalTrampoline, ExperimentalRegExp)
#undef REGEXP

// Stacks don't switch here, so this is the same as for other callers.
u32 Builtins_WasmCEntry(u32 function, u32 argc, u32 context) {
  return Builtins_CEntry_Return1_ArgvOnStack_NoBuiltinExit(function, argc,
                                                           context);
}
void Builtins_DirectCEntry() { v8_unreachable("DirectCEntry"); }

// --- On-stack replacement ----------------------------------------------------

u32 Builtins_InterpreterOnStackReplacement(u32 code, u32 parameter_count,
                                           u32 context) {
  if (code == 0) {
    u32 fp = Enter(StackFrame::INTERNAL, SELF(InterpreterOnStackReplacement));
    code = CallRuntime(Runtime::kCompileOptimizedOSR, context, {});
    Leave(fp);
    if (code == 0) return 0;
  }
  // The caller is a bytecode handler, whose frame this drops.
  u32 fp = v8_fp = M(u32, v8_fp);
  v8_sp = fp + 8;
  u32 value = ((JSCode)v8_code_entry(code))(
      M(u32, fp - 8), LoadUndefined(), M(u32, fp - 12), M(u32, fp - 4));
  throw V8Returned{value};
}

#undef SELF
#undef JS_PARAMS
