# weval for running processes

[weval](https://github.com/bytecodealliance/weval) turns an interpreter into a
compiler: given the interpreter's function and a program that never changes, it
makes a function for that program alone. These patches make it work on a process
that runs on Linux on WebAssembly, and only output the new functions.

1. Annotate the interpreter with `weval.h`. Name its function in a
   `WEVAL_DEFINE_TARGET`.
2. `weval prepare -i linked.wasm -o program` makes the program that runs from
   what the linker made. Keep `linked.wasm`. weval finds the interpreter's
   function by an export or by its name. Programs with `tmap()` have no exports,
   so keep the names: no `-s`, and `--no-wasm-opt` if Clang finds a `wasm-opt`.
3. The process calls `weval_request()` for each function it wants, and writes its
   memory to a file with `weval_write_memory()` of `weval-chunk.h`.
4. `weval chunk -i linked.wasm --memory memory -o chunk --addresses addresses`
   specializes. With `--serve`, it stays and takes more requests from its input.
5. The process loads `chunk` with `weval_load_chunk()`, which stores a function
   pointer where each request asked for one. It uses `tmap()`: the functions take
   consecutive slots of the function table. `addresses` has a little-endian 32-bit
   address for each of them, where its pointer goes.

`tests/chunk.mjs` does all of this in Node, without `weval-chunk.h`.

## What to know

- `weval_update_context()` needs a constant argument. Clang merges calls that
  differ only in that, unless they are `__attribute__((nomerge))`.
- Specialized functions call the rest of the program through the function
  table. Inline what they call often, and give the interpreter's function no
  locals in memory: then it needs no stack pointer, which is also behind such
  calls.
- V8 cannot switch from its baseline code to optimized code in the middle of a
  function. A specialized function that is called once and then loops stays slow,
  and may lose to the interpreter. So let loops leave the function now and then,
  and enter it again where they were: pass the number of the entry, take it
  through `weval_specialize_value()`, and call `weval_update_context()` with the
  entry's constant program counter. All entries then share their code.
  Only enter at outermost loops: a loop with two ways in is compiled twice.
- weval gives up on a function that needs more than a million values, and it
  stays interpreted.
- An interpreter's function may catch exceptions, but has to
  `weval_sync_stack()` first if it uses weval's virtual stack. It cannot throw or
  catch a tag that the program does not import.
- What is left of an interpreter is its state in memory. Keep its registers in
  `weval_read_reg()` and `weval_write_reg()`: V8 predicts the dispatch itself
  well, so removing only that gains little.
