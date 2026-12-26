# Builtins as C++

A WebAssembly program can't jump into bytes that it has in memory, so V8 can't
bring its builtins as an embedded blob of machine code. On such a host,
mksnapshot writes them as C++ instead, which is compiled into V8:

    mksnapshot --cpp_builtins_src=<directory> ...

V8 itself is configured for 32-bit ARM, as for a simulator build: the object
layout, the calling convention descriptors and the registers in them are ARM's.
Only the last step differs. Where the backend would select instructions,
`src/compiler/turboshaft/cpp-emitter.cc` writes the graph as a C++ function.

- `builtins-gen.h` declares every builtin, `builtins-<n>.cc` define them, and
  `builtins-table.cc` is the table `v8_cpp_builtins`, by builtin id.
- `prelude.h` is what the generated code uses.
- `hand-written.cc` has the builtins that other targets write in assembly. It
  follows `src/builtins/arm/builtins-arm.cc`. mksnapshot defines a weak version
  of each, which aborts with its name.

Functions that Turbofan optimizes follow the same conventions, but become
WebAssembly modules: see `src/compiler/turboshaft/wasm-writer.cc`.

## Calls

A builtin is a C++ function `Builtins_<Name>` whose parameters are the
descriptor's register parameters. Its address, a table slot, is what V8 keeps
as the entry point. JavaScript functions all have the type

    u32(u32 target, u32 new_target, u32 argc, u32 context)

Two results are returned as a `u64`, the first in the low half. Tail calls are
`musttail`, so a chain of bytecode handlers doesn't grow the stack.

## Stack

WebAssembly keeps locals where the garbage collector can't see them. So V8's
stack is an ordinary block of memory, with its registers in the thread-locals
`v8_sp` and `v8_fp`. JavaScript arguments are pushed there. The callee pops
them, and the caller doesn't rely on `v8_sp` after a call.

A frame has the layout that V8 expects, with two differences:

- The slot for the return address holds the function itself, since there are no
  return addresses to look up.
- The fixed part is followed by a word with the size of the untagged part. All
  slots below the untagged part are tagged, so no safepoint table is needed.

Before a call that can allocate, a function stores its live tagged values in
the tagged part, and loads them again after it.

The C++ stack grows as well. Its use is counted with `NATIVE_FRAME`, because the
engine's own stack, which overflows first, can't be measured.

## Exceptions

To throw, V8 finds the frame that handles the exception and throws `V8Unwind`.
A call in a `try` block sets `v8_has_handler` in its frame, catches that, and
throws it again if the handler is in another frame.
