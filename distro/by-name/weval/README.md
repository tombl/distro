# weval for running processes

[weval](https://github.com/bytecodealliance/weval) turns an interpreter into a
compiler: given the interpreter's function and a program that never changes, it
makes a function for that program alone. These patches make it work on a process
that runs on Linux on WebAssembly, and only output the new functions, which the
process loads with `tmap()`.

1. Annotate the interpreter with `weval.h`. Name its function in a
   `WEVAL_DEFINE_TARGET`.
2. `weval prepare -i linked.wasm -o program` makes the program that runs from
   what the linker made. Keep `linked.wasm`.
3. The process makes requests, and writes its memory with `weval_write_memory()`
   of `weval-chunk.h`.
4. `weval chunk -i linked.wasm --memory memory -o chunk --addresses addresses`
   specializes. With `--serve`, it stays and takes more requests from its input.
5. The process loads the result with `weval_load_chunk()`, which stores a
   function pointer where each request asked for one.

## What to know

- `weval_update_context()` needs a constant argument. Clang merges calls that
  differ only in that, unless they are `__attribute__((nomerge))`.
- Specialized functions call the rest of the program through the function
  table. Inline what they call often, and give the interpreter's function no
  locals in memory: then it needs no stack pointer, which is also behind such
  calls.
- V8 cannot switch from its baseline code to optimized code in the middle of a
  function. A specialized function that is called once and then loops stays slow,
  and may lose to the interpreter.
- An interpreter's function may catch exceptions, but has to
  `weval_sync_stack()` first if it uses weval's virtual stack. It cannot throw or
  catch a tag that the program does not import.

## Lua

`lua/weval.patch` is for Lua 5.4.8, with `lua/main.c` for its `main()`. It needs
a kernel and a libc with `tmap()`. `lua-bench -w DIR script.lua` writes
`DIR/memory`, and waits for `DIR/chunk` and `DIR/addresses`.
